const crypto = require("crypto");
const {
    onCall,
    onRequest,
    HttpsError,
} = require("firebase-functions/v2/https");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { logger } = require("firebase-functions");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const {
    getFirestore,
    Timestamp,
    FieldValue,
} = require("firebase-admin/firestore");
const axios = require("axios");
const {
    MercadoPagoConfig,
    Payment,
} = require("mercadopago");
const {
    onDocumentCreated,
    onDocumentWritten,
} = require("firebase-functions/v2/firestore");
const { getMessaging } = require("firebase-admin/messaging");

initializeApp();

// ============================================================
// FIREBASE SECRETS
// ============================================================

const MERCADOPAGO_ACCESS_TOKEN =
    defineSecret("MERCADOPAGO_ACCESS_TOKEN");

const MERCADOPAGO_WEBHOOK_SECRET =
    defineSecret("MERCADOPAGO_WEBHOOK_SECRET");

const SUPERFRETE_TOKEN =
    defineSecret("SUPERFRETE_TOKEN");

// ============================================================
// PREÇO EFETIVO DO PRODUTO
// ============================================================

function getEffectiveProductPrice(product = {}) {
    const regularPrice = Number(product.price || 0);
    const promotionalPrice = Number(
        product.promotionalPrice || 0
    );

    if (
        !Number.isFinite(regularPrice) ||
        regularPrice < 0
    ) {
        return null;
    }

    const hasValidPromotion =
        Number.isFinite(promotionalPrice) &&
        promotionalPrice > 0 &&
        promotionalPrice < regularPrice;

    return hasValidPromotion
        ? promotionalPrice
        : regularPrice;
}


// ============================================================
// CONTROLE DE RESERVAS DE PEDIDOS
// ============================================================

function aggregateOrderItems(items) {
    const quantities = new Map();

    if (!Array.isArray(items) || items.length === 0) {
        throw new Error("INVALID_ORDER_ITEMS");
    }

    for (const item of items) {
        const id = String(item?.id || "").trim();
        const qty = Number(item?.qty || 0);

        if (
            !id ||
            !Number.isInteger(qty) ||
            qty <= 0
        ) {
            throw new Error("INVALID_ORDER_ITEMS");
        }

        quantities.set(
            id,
            (quantities.get(id) || 0) + qty
        );
    }

    return Array.from(
        quantities,
        ([id, qty]) => ({ id, qty })
    );
}


// ============================================================
// LIBERA RESERVA DE ESTOQUE E CUPOM
// ============================================================

async function releaseOrderReservation(
    orderId,
    reason = "payment_not_completed",
    paymentStatus = null,
    orderStatus = null
) {
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);

    return db.runTransaction(async (transaction) => {
        const orderDoc = await transaction.get(orderRef);

        if (!orderDoc.exists) {
            return {
                released: false,
                reason: "order_not_found",
            };
        }

        const order = orderDoc.data();

        // Impede liberação duplicada.
        if (order.reservation?.status !== "active") {
            return {
                released: false,
                reason: "reservation_not_active",
            };
        }

        const items = aggregateOrderItems(order.items);

        const productRefs = items.map((item) =>
            db.collection("products").doc(item.id)
        );

        const productDocs = productRefs.length
            ? await transaction.getAll(...productRefs)
            : [];

        const couponCode = String(
            order.cupomUsado || ""
        ).trim().toUpperCase();

        const couponRef = couponCode
            ? db.collection("coupons").doc(couponCode)
            : null;

        const couponDoc = couponRef
            ? await transaction.get(couponRef)
            : null;

        // Valida todos os contadores antes de escrever.
        for (let i = 0; i < productDocs.length; i++) {
            const productDoc = productDocs[i];
            const reservedStock = Number(
                productDoc.data()?.reservedStock || 0
            );

            if (
                !productDoc.exists ||
                !Number.isFinite(reservedStock) ||
                reservedStock < items[i].qty
            ) {
                transaction.update(orderRef, {
                    "reservation.status": "review_required",
                    "reservation.reviewReason":
                        "reserved_stock_inconsistent",
                    "reservation.reviewAt": Timestamp.now(),
                });

                return {
                    released: false,
                    reason: "reserved_stock_inconsistent",
                };
            }
        }

        if (
            couponRef &&
            (
                !couponDoc?.exists ||
                !Number.isFinite(
                    Number(couponDoc.data()?.reservado || 0)
                ) ||
                Number(couponDoc.data()?.reservado || 0) < 1
            )
        ) {
            transaction.update(orderRef, {
                "reservation.status": "review_required",
                "reservation.reviewReason":
                    "reserved_coupon_inconsistent",
                "reservation.reviewAt": Timestamp.now(),
            });

            return {
                released: false,
                reason: "reserved_coupon_inconsistent",
            };
        }

        // Libera estoque reservado.
        for (let i = 0; i < productDocs.length; i++) {
            transaction.update(productRefs[i], {
                reservedStock: FieldValue.increment(
                    -items[i].qty
                ),
            });
        }

        // Libera o uso reservado do cupom.
        if (couponRef) {
            transaction.update(couponRef, {
                reservado: FieldValue.increment(-1),
            });
        }

        const orderUpdate = {
            "reservation.status": "released",
            "reservation.releasedAt": Timestamp.now(),
            "reservation.releaseReason": reason,
        };

        if (orderStatus) {
            orderUpdate.status = orderStatus;
        }

        if (paymentStatus) {
            orderUpdate.paymentStatus = paymentStatus;
        }

        transaction.update(orderRef, orderUpdate);

        return {
            released: true,
            reason,
        };
    });
}


// ============================================================
// CONFIRMA PAGAMENTO E CONSOME A RESERVA
// ============================================================

async function settleApprovedOrder(orderId, paymentInfo) {
    const db = getFirestore();
    const orderRef = db.collection("orders").doc(orderId);

    return db.runTransaction(async (transaction) => {
        const orderDoc = await transaction.get(orderRef);

        if (!orderDoc.exists) {
            return {
                settled: false,
                reason: "order_not_found",
            };
        }

        const order = orderDoc.data();

        // Idempotência: não baixa estoque duas vezes.
        if (
            order.status === "paid" &&
            order.reservation?.status === "consumed"
        ) {
            return {
                settled: true,
                alreadySettled: true,
            };
        }

        // Pagamento aprovado sem reserva ativa:
        // não podemos garantir que ainda exista estoque.
        if (
            order.reservation?.status !== "active" ||
            order.status === "cancelled"
        ) {
            transaction.update(orderRef, {
                status: "payment_review_required",
                paymentStatus: "approved",
                paymentId: String(paymentInfo.id),
                paymentDetail:
                    String(paymentInfo.status_detail || ""),
                paymentReviewReason:
                    "reservation_not_active",
                paymentReviewAt: Timestamp.now(),
            });

            return {
                settled: false,
                reason: "reservation_not_active",
            };
        }

        const items = aggregateOrderItems(order.items);

        const productRefs = items.map((item) =>
            db.collection("products").doc(item.id)
        );

        const productDocs = productRefs.length
            ? await transaction.getAll(...productRefs)
            : [];

        const couponCode = String(
            order.cupomUsado || ""
        ).trim().toUpperCase();

        const couponRef = couponCode
            ? db.collection("coupons").doc(couponCode)
            : null;

        const couponDoc = couponRef
            ? await transaction.get(couponRef)
            : null;

        // Confere estoque físico e reservado.
        for (let i = 0; i < productDocs.length; i++) {
            const productDoc = productDocs[i];

            if (!productDoc.exists) {
                transaction.update(orderRef, {
                    status: "payment_review_required",
                    paymentStatus: "approved",
                    paymentId: String(paymentInfo.id),
                    paymentReviewReason:
                        "product_not_found",
                    paymentReviewAt: Timestamp.now(),
                });

                return {
                    settled: false,
                    reason: "product_not_found",
                };
            }

            const product = productDoc.data();

            const stock = Number(product.stock || 0);
            const reservedStock = Number(
                product.reservedStock || 0
            );

            if (
                !Number.isFinite(stock) ||
                !Number.isFinite(reservedStock) ||
                stock < items[i].qty ||
                reservedStock < items[i].qty
            ) {
                transaction.update(orderRef, {
                    status: "payment_review_required",
                    paymentStatus: "approved",
                    paymentId: String(paymentInfo.id),
                    paymentReviewReason:
                        "insufficient_inventory",
                    paymentReviewAt: Timestamp.now(),
                });

                return {
                    settled: false,
                    reason: "insufficient_inventory",
                };
            }
        }

        // Confere a reserva do cupom.
        const reservedCouponUses = couponRef
            ? Number(couponDoc?.data()?.reservado ?? 0)
            : 0;

        if (
            couponRef &&
            (
                !couponDoc?.exists ||
                !Number.isFinite(reservedCouponUses) ||
                reservedCouponUses < 1
            )
        ) {
            transaction.update(orderRef, {
                status: "payment_review_required",
                paymentStatus: "approved",
                paymentId: String(paymentInfo.id),
                paymentReviewReason:
                    "reserved_coupon_inconsistent",
                paymentReviewAt: Timestamp.now(),
            });

            return {
                settled: false,
                reason: "reserved_coupon_inconsistent",
            };
        }

        // Baixa estoque físico e remove a reserva.
        for (let i = 0; i < productDocs.length; i++) {
            transaction.update(productRefs[i], {
                stock: FieldValue.increment(-items[i].qty),
                reservedStock: FieldValue.increment(-items[i].qty),
            });
        }

        // Transforma o cupom reservado em uso confirmado.
        if (couponRef) {
            transaction.update(couponRef, {
                reservado: FieldValue.increment(-1),
                usado: FieldValue.increment(1),
            });
        }

        // Confirma o pedido.
        transaction.update(orderRef, {
            status: "paid",
            paymentStatus: "approved",
            paymentId: String(paymentInfo.id),
            paymentDetail:
                String(paymentInfo.status_detail || ""),
            paymentUpdatedAt: Timestamp.now(),
            paidAt: Timestamp.now(),

            "reservation.status": "consumed",
            "reservation.consumedAt": Timestamp.now(),
        });

        return {
            settled: true,
            alreadySettled: false,
        };
    });
}

// ============================================================
// ATUALIZA METADADOS DO PAGAMENTO SEM SOBRESCREVER O WEBHOOK
// ============================================================

async function updatePaymentMetadataIfUnprocessed(
    orderRef,
    updates
) {
    const db = getFirestore();

    return db.runTransaction(async (transaction) => {
        const orderDoc = await transaction.get(orderRef);

        if (!orderDoc.exists) {
            return false;
        }

        const order = orderDoc.data();

        // Só atualiza enquanto o pedido ainda aguarda
        // o primeiro registro do resultado do pagamento.
        if (
            order.status !== "pending" ||
            order.reservation?.status !== "active" ||
            order.paymentStatus !== "creating"
        ) {
            return false;
        }

        transaction.update(orderRef, updates);

        return true;
    });
}

// ============================================================
// ATUALIZAÇÃO SERVERLESS DE DASHBOARD E CRM
// ============================================================

exports.atualizarMetricas = onDocumentWritten(
    "orders/{orderId}",
    async (event) => {
        const order = event.data.after.exists
            ? event.data.after.data()
            : null;

        const previous = event.data.before.exists
            ? event.data.before.data()
            : null;

        // Se o pedido acabou de ser PAGO
        const isNowPaid =
            order &&
            order.status === "paid" &&
            (!previous || previous.status !== "paid");

        if (isNowPaid) {
            const db = getFirestore();
            const valor = order.total || 0;
            const email = order.customer?.email;

            // 1. Atualiza o Dashboard
            await db.collection("system").doc("dashboard_stats").set(
                {
                    faturamentoTotal: FieldValue.increment(valor),
                    pedidosPagos: FieldValue.increment(1),
                },
                { merge: true }
            );

            // 2. Atualiza ou cria a ficha do cliente no CRM
            if (email) {
                await db
                    .collection("customers")
                    .doc(email.toLowerCase())
                    .set(
                        {
                            nome: order.customer?.name || "Cliente",
                            email: email.toLowerCase(),
                            telefone: order.customer?.phone || "",
                            ltv: FieldValue.increment(valor),
                            totalPedidos: FieldValue.increment(1),
                            ultimoPedido: Timestamp.now(),
                        },
                        { merge: true }
                    );
            }
        }
    }
);

// ============================================================
// NOTIFICAÇÃO DE NOVO PEDIDO PARA ADMINISTRADORES
// ============================================================

exports.notificarNovoPedido = onDocumentCreated(
    {
        region: "southamerica-east1",
        document: "orders/{orderId}",
    },
    async (event) => {
        const orderSnapshot = event.data;

        if (!orderSnapshot) {
            logger.warn(
                "Novo pedido sem snapshot de dados."
            );
            return;
        }

        const order =
            orderSnapshot.data();

        const orderId =
            event.params.orderId;

        const customerName =
            String(
                order?.customer?.name ||
                "Cliente"
            ).trim();

        const total =
            Number(
                order?.total || 0
            );

        const totalFormatado =
            total.toLocaleString(
                "pt-BR",
                {
                    style: "currency",
                    currency: "BRL",
                }
            );

        try {
            const db =
                getFirestore();

            // ========================================================
            // BUSCA OS TOKENS REGISTRADOS
            // ========================================================

            const tokenSnapshot =
                await db
                    .collection(
                        "notificationTokens"
                    )
                    .get();

            if (
                tokenSnapshot.empty
            ) {
                logger.info(
                    "Nenhum token de notificação registrado."
                );
                return;
            }

            // ========================================================
            // GARANTE QUE SOMENTE ADMINS RECEBAM
            // ========================================================

            const tokenDocs =
                tokenSnapshot.docs;

            const uidSet =
                new Set();

            for (
                const tokenDoc of tokenDocs
            ) {
                const uid =
                    String(
                        tokenDoc.data()?.uid ||
                        ""
                    ).trim();

                if (uid) {
                    uidSet.add(uid);
                }
            }

            const uidList =
                Array.from(uidSet);

            if (
                uidList.length === 0
            ) {
                logger.info(
                    "Nenhum token associado a usuário válido."
                );
                return;
            }

            const roleRefs =
                uidList.map(
                    (uid) =>
                        db
                            .collection("roles")
                            .doc(uid)
                );

            const roleDocs =
                await db.getAll(
                    ...roleRefs
                );

            const adminUids =
                new Set();

            for (
                const roleDoc of roleDocs
            ) {
                if (
                    roleDoc.exists &&
                    roleDoc.data()?.admin === true
                ) {
                    adminUids.add(
                        roleDoc.id
                    );
                }
            }

            const tokens =
                tokenDocs
                    .filter(
                        (tokenDoc) => {
                            const data =
                                tokenDoc.data();

                            return (
                                adminUids.has(
                                    String(
                                        data?.uid ||
                                        ""
                                    ).trim()
                                ) &&
                                String(
                                    data?.token ||
                                    ""
                                ).trim()
                            );
                        }
                    )
                    .map(
                        (tokenDoc) =>
                            String(
                                tokenDoc.data().token
                            ).trim()
                    );

            if (
                tokens.length === 0
            ) {
                logger.info(
                    "Nenhum token de administrador disponível."
                );
                return;
            }

            // ========================================================
            // ENVIA A NOTIFICAÇÃO
            // ========================================================

            const messaging =
                getMessaging();

            const message = {
                notification: {
                    title:
                        "Novo pedido recebido",

                    body:
                        `${customerName} realizou um pedido de ${totalFormatado}.`,
                },

                data: {
                    orderId:
                        String(orderId),

                    type:
                        "new_order",
                },

                webpush: {
                    notification: {
                        icon:
                            "/favicon.ico",

                        badge:
                            "/favicon.ico",

                        requireInteraction:
                            true,
                    },
                },
            };

            // FCM permite no máximo 500 tokens por envio.
            const tokenChunks = [];

            for (
                let i = 0;
                i < tokens.length;
                i += 500
            ) {
                tokenChunks.push(
                    tokens.slice(
                        i,
                        i + 500
                    )
                );
            }

            let successCount = 0;
            let failureCount = 0;

            for (
                const tokenChunk of tokenChunks
            ) {
                const response =
                    await messaging
                        .sendEachForMulticast({
                            tokens:
                                tokenChunk,

                            ...message,
                        });

                successCount +=
                    response.successCount;

                failureCount +=
                    response.failureCount;

                // ====================================================
                // REMOVE TOKENS INVÁLIDOS
                // ====================================================

                for (
                    let i = 0;
                    i <
                    response.responses.length;
                    i++
                ) {
                    const sendResponse =
                        response.responses[i];

                    if (
                        sendResponse.success
                    ) {
                        continue;
                    }

                    const errorCode =
                        sendResponse.error?.code;

                    if (
                        errorCode ===
                        "messaging/registration-token-not-registered" ||
                        errorCode ===
                        "messaging/invalid-registration-token"
                    ) {
                        const invalidToken =
                            tokenChunk[i];

                        await db
                            .collection(
                                "notificationTokens"
                            )
                            .doc(
                                invalidToken
                            )
                            .delete();

                        logger.info(
                            "Token FCM inválido removido.",
                            {
                                token:
                                    invalidToken,
                            }
                        );
                    }
                }
            }

            logger.info(
                "Notificação de novo pedido enviada.",
                {
                    orderId,
                    successCount,
                    failureCount,
                    totalTokens:
                        tokens.length,
                }
            );

        } catch (error) {
            logger.error(
                "Erro ao enviar notificação de novo pedido.",
                {
                    orderId,
                    message:
                        error?.message,

                    code:
                        error?.code,
                }
            );

            // A notificação não pode interromper
            // nem invalidar a criação do pedido.
        }
    }
);

// ============================================================
// FUNÇÃO DE CRIAR PEDIDO
// ============================================================

exports.createorder = onCall(
    {
        region: "southamerica-east1",
        secrets: [MERCADOPAGO_ACCESS_TOKEN],
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError(
                "unauthenticated",
                "Precisa estar autenticado."
            );
        }

        const userId = request.auth.uid;

        const {
            items,
            customer,
            shipping,
            cupom,
            payment,
        } = request.data || {};

        const db = getFirestore();

        if (!Array.isArray(items) || items.length === 0) {
            throw new HttpsError(
                "invalid-argument",
                "Carrinho vazio."
            );
        }

        if (!customer || !payment) {
            throw new HttpsError(
                "invalid-argument",
                "Dados do pedido incompletos."
            );
        }

        const quoteId = String(
            shipping?.quoteId || ""
        ).trim();

        const selectedShippingMethod = String(
            shipping?.method || ""
        ).trim().slice(0, 100);

        if (!quoteId || !selectedShippingMethod) {
            throw new HttpsError(
                "invalid-argument",
                "Frete não selecionado."
            );
        }

        const paymentMethodId = String(
            payment?.payment_method_id || ""
        ).trim();

        if (!paymentMethodId) {
            throw new HttpsError(
                "invalid-argument",
                "Método de pagamento inválido."
            );
        }

        const reservationDurationMs = 60 * 60 * 1000;

        try {
            const orderRef = db.collection("orders").doc();

            // ============================================================
            // NORMALIZA E AGRUPA PRODUTOS REPETIDOS
            // ============================================================

            const quantitiesByProduct = new Map();

            for (const item of items) {
                const id = String(item?.id || "").trim();
                const qty = Number(item?.qty || 0);

                if (
                    !id ||
                    !Number.isInteger(qty) ||
                    qty <= 0
                ) {
                    throw new HttpsError(
                        "invalid-argument",
                        "Itens do carrinho inválidos."
                    );
                }

                quantitiesByProduct.set(
                    id,
                    (quantitiesByProduct.get(id) || 0) + qty
                );
            }

            const normalizedItems = Array.from(
                quantitiesByProduct,
                ([id, qty]) => ({ id, qty })
            );

            const productRefs = normalizedItems.map(
                (item) =>
                    db.collection("products").doc(item.id)
            );

            const quoteRef = db
                .collection("shippingQuotes")
                .doc(quoteId);

            const couponCode = String(
                cupom?.codigo || ""
            ).trim().toUpperCase();

            const couponRef = couponCode
                ? db.collection("coupons").doc(couponCode)
                : null;

            const reservationExpiresAt = Timestamp.fromMillis(
                Date.now() + reservationDurationMs
            );

            // ============================================================
            // TRANSAÇÃO: VALIDAR E RESERVAR
            // Nenhuma chamada externa deve acontecer aqui.
            // ============================================================

            const orderData = await db.runTransaction(
                async (transaction) => {
                    const productDocs = await transaction.getAll(
                        ...productRefs
                    );

                    const quoteDoc = await transaction.get(
                        quoteRef
                    );

                    const couponDoc = couponRef
                        ? await transaction.get(couponRef)
                        : null;

                    const itemsForOrder = [];
                    const stockReservations = [];

                    let subtotalAmount = 0;

                    // ----------------------------------------------------
                    // PRODUTOS E ESTOQUE DISPONÍVEL
                    // ----------------------------------------------------

                    for (let i = 0; i < productDocs.length; i++) {
                        const productDoc = productDocs[i];
                        const cartItem = normalizedItems[i];

                        if (!productDoc.exists) {
                            throw new HttpsError(
                                "not-found",
                                "Produto não encontrado."
                            );
                        }

                        const product = productDoc.data();

                        const price = getEffectiveProductPrice(product);

                        const stock = Number(product.stock || 0);
                        const reservedStock = Number(
                            product.reservedStock || 0
                        );

                        const availableStock =
                            stock - reservedStock;

                        if (
                            !Number.isFinite(price) ||
                            price < 0
                        ) {
                            throw new HttpsError(
                                "failed-precondition",
                                "Produto com preço inválido."
                            );
                        }

                        if (
                            !Number.isFinite(stock) ||
                            !Number.isFinite(reservedStock) ||
                            availableStock < cartItem.qty
                        ) {
                            throw new HttpsError(
                                "failed-precondition",
                                `Estoque insuficiente para ${String(
                                    product.name || "o produto"
                                )}.`
                            );
                        }

                        subtotalAmount += price * cartItem.qty;

                        itemsForOrder.push({
                            id: productDoc.id,
                            name: String(
                                product.name || "Produto"
                            ).slice(0, 200),
                            price,
                            qty: cartItem.qty,
                        });

                        stockReservations.push({
                            ref: productDoc.ref,
                            qty: cartItem.qty,
                        });
                    }

                    subtotalAmount = Number(
                        subtotalAmount.toFixed(2)
                    );

                    // ----------------------------------------------------
                    // COTAÇÃO DE FRETE
                    // ----------------------------------------------------

                    if (!quoteDoc.exists) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Cotação de frete expirada. Calcule novamente."
                        );
                    }

                    const quote = quoteDoc.data();

                    const quoteExpiresAt =
                        quote.expiresAt?.toMillis?.() || 0;

                    if (
                        quote.userId !== userId ||
                        quoteExpiresAt < Date.now()
                    ) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Cotação de frete inválida ou expirada."
                        );
                    }

                    // ----------------------------------------------------
                    // CONFERE SE O CARRINHO DA COTAÇÃO É O MESMO
                    // ----------------------------------------------------

                    const aggregateCart = (cartItems) => {
                        const map = new Map();

                        for (const item of cartItems) {
                            const id = String(item?.id || "");
                            const qty = Number(item?.qty || 0);

                            map.set(
                                id,
                                (map.get(id) || 0) + qty
                            );
                        }

                        return Array.from(
                            map,
                            ([id, qty]) => ({ id, qty })
                        ).sort((a, b) =>
                            a.id.localeCompare(b.id)
                        );
                    };

                    const quoteItems = Array.isArray(quote.items)
                        ? aggregateCart(quote.items)
                        : [];

                    const currentItems = aggregateCart(
                        normalizedItems
                    );

                    const sameCart =
                        quoteItems.length === currentItems.length &&
                        quoteItems.every(
                            (item, index) =>
                                item.id === currentItems[index].id &&
                                item.qty === currentItems[index].qty
                        );

                    if (!sameCart) {
                        throw new HttpsError(
                            "failed-precondition",
                            "O carrinho foi alterado. Calcule o frete novamente."
                        );
                    }

                    // ----------------------------------------------------
                    // OPÇÃO DE FRETE
                    // ----------------------------------------------------

                    const selectedOption = Array.isArray(
                        quote.options
                    )
                        ? quote.options.find(
                            (option) =>
                                String(option?.name || "") ===
                                selectedShippingMethod
                        )
                        : null;

                    if (!selectedOption) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Opção de frete inválida."
                        );
                    }

                    const freteCusto = Number(
                        selectedOption.price || 0
                    );

                    if (
                        !Number.isFinite(freteCusto) ||
                        freteCusto < 0
                    ) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Valor de frete inválido."
                        );
                    }

                    // ----------------------------------------------------
                    // CUPOM: CONSIDERA USOS JÁ RESERVADOS
                    // ----------------------------------------------------

                    let valorDesconto = 0;
                    let cupomValidoParaUso = false;

                    if (couponCode && couponDoc?.exists) {
                        const couponData = couponDoc.data();

                        const ativo = couponData.ativo !== false;
                        const usado = Number(couponData.usado || 0);
                        const reservado = Number(
                            couponData.reservado || 0
                        );
                        const limiteUso = Number(
                            couponData.limiteUso || 0
                        );
                        const valorMinimo = Number(
                            couponData.valorMinimo || 0
                        );

                        if (
                            ativo &&
                            usado + reservado < limiteUso &&
                            subtotalAmount >= valorMinimo
                        ) {
                            const valorCupom = Number(
                                couponData.valor || 0
                            );

                            if (couponData.tipo === "fixo") {
                                valorDesconto = valorCupom;
                            } else if (
                                couponData.tipo === "percentual"
                            ) {
                                valorDesconto =
                                    subtotalAmount *
                                    (valorCupom / 100);
                            }

                            valorDesconto = Number(
                                Math.min(
                                    Math.max(0, valorDesconto),
                                    subtotalAmount
                                ).toFixed(2)
                            );

                            cupomValidoParaUso = true;
                        }
                    }

                    // ----------------------------------------------------
                    // TOTAL
                    // ----------------------------------------------------

                    const valorTotalFinal = Number(
                        Math.max(
                            0,
                            subtotalAmount -
                            valorDesconto +
                            freteCusto
                        ).toFixed(2)
                    );

                    if (valorTotalFinal <= 0) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Valor do pedido inválido."
                        );
                    }

                    // ----------------------------------------------------
                    // RESERVA ESTOQUE
                    // ----------------------------------------------------

                    for (const reservation of stockReservations) {
                        transaction.update(
                            reservation.ref,
                            {
                                reservedStock: FieldValue.increment(
                                    reservation.qty
                                ),
                            }
                        );
                    }

                    // ----------------------------------------------------
                    // RESERVA CUPOM
                    // ----------------------------------------------------

                    if (cupomValidoParaUso && couponRef) {
                        transaction.update(
                            couponRef,
                            {
                                reservado: FieldValue.increment(1),
                            }
                        );
                    }

                    // ----------------------------------------------------
                    // CRIA PEDIDO PENDENTE
                    // ----------------------------------------------------

                    const newOrderData = {
                        userId,
                        items: itemsForOrder,
                        subtotal: subtotalAmount,
                        desconto: valorDesconto,

                        cupomUsado: cupomValidoParaUso
                            ? couponCode
                            : null,

                        shipping: {
                            method: selectedOption.name,
                            cost: freteCusto,
                        },

                        total: valorTotalFinal,
                        customer: customer || {},

                        status: "pending",

                        paymentStatus: "creating",
                        paymentId: null,

                        reservation: {
                            status: "active",
                            expiresAt: reservationExpiresAt,
                            createdAt: Timestamp.now(),
                        },

                        // Controle individual da próxima tentativa de reconciliação.
                        reconciliation: {
                            nextAttemptAt: reservationExpiresAt,
                            notFoundCount: 0,
                        },

                        createdAt: Timestamp.now(),
                    };

                    transaction.set(orderRef, newOrderData);

                    return {
                        items: itemsForOrder,
                        total: valorTotalFinal,
                        expiresAt: reservationExpiresAt,
                    };
                }
            );

            // ============================================================
            // MERCADO PAGO: FORA DA TRANSAÇÃO DO FIRESTORE
            // ============================================================

            const client = new MercadoPagoConfig({
                accessToken: MERCADOPAGO_ACCESS_TOKEN.value(),
            });

            const mpPayment = new Payment(client);

            const paymentBody = {
                transaction_amount: orderData.total,

                description: "Compra na Olomi",

                installments: Number(
                    payment?.installments || 1
                ),

                payment_method_id: paymentMethodId,

                payer: {
                    email:
                        payment?.payer?.email ||
                        customer?.email,
                },

                external_reference: orderRef.id,
            };

            if (payment?.token) {
                paymentBody.token = payment.token;
            }

            if (payment?.payer?.identification?.number) {
                paymentBody.payer.identification =
                    payment.payer.identification;
            }

            if (payment?.issuer_id) {
                paymentBody.issuer_id = payment.issuer_id;
            }

            // PIX: validade alinhada à reserva de estoque.
            if (paymentMethodId === "pix") {
                paymentBody.date_of_expiration =
                    orderData.expiresAt.toDate().toISOString();
            }

            let mpResponse;

            try {
                mpResponse = await mpPayment.create({
                    body: paymentBody,

                    requestOptions: {
                        idempotencyKey: orderRef.id,
                    },
                });
            } catch (mpError) {
                logger.error(
                    "Erro ao criar pagamento no Mercado Pago",
                    {
                        orderId: orderRef.id,
                        status: mpError?.status,
                        message: mpError?.message,
                    }
                );

                // Não liberar a reserva aqui:
                // a solicitação pode ter sido processada pelo Mercado Pago
                // mesmo que a resposta não tenha chegado ao servidor.
                await updatePaymentMetadataIfUnprocessed(
                    orderRef,
                    {
                        paymentStatus: "creation_unknown",
                        paymentErrorAt: Timestamp.now(),
                    }
                );

                throw new HttpsError(
                    "aborted",
                    "Não foi possível confirmar a resposta do pagamento. Sua reserva foi mantida temporariamente. Consulte Meus Pedidos antes de tentar novamente."
                );
            }

            // ============================================================
            // REGISTRA A RESPOSTA DO MERCADO PAGO
            // O status do pedido continua pending até a confirmação segura.
            // ============================================================

            await updatePaymentMetadataIfUnprocessed(
                orderRef,
                {
                    paymentId: mpResponse.id || null,

                    paymentStatus: String(
                        mpResponse.status || "pending"
                    ),

                    paymentDetail: String(
                        mpResponse.status_detail || ""
                    ),

                    paymentUpdatedAt: Timestamp.now(),
                }
            );

            return {
                status: "success",
                orderId: orderRef.id,
                paymentStatus: mpResponse.status || "pending",
                paymentResponse: mpResponse,
            };

        } catch (error) {
            logger.error(
                "Erro capturado no backend",
                {
                    code: error?.code,
                    message: error?.message,
                }
            );

            if (error instanceof HttpsError) {
                throw error;
            }

            throw new HttpsError(
                "internal",
                "Não foi possível concluir o pedido. Tente novamente."
            );
        }
    }
);

// ============================================================
// FUNÇÃO DE CALCULAR FRETE
// ============================================================

exports.calcularfrete = onCall(
    {
        region: "southamerica-east1",
        secrets: [SUPERFRETE_TOKEN],
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError(
                "unauthenticated",
                "Precisa estar autenticado."
            );
        }

        const { cepDestino, items } =
            request.data || {};

        if (
            !cepDestino ||
            !Array.isArray(items) ||
            items.length === 0
        ) {
            throw new HttpsError(
                "invalid-argument",
                "CEP e itens são obrigatórios."
            );
        }

        const cep = String(cepDestino)
            .replace(/\D/g, "");

        if (cep.length !== 8) {
            throw new HttpsError(
                "invalid-argument",
                "CEP inválido."
            );
        }

        const normalizedItems =
            items.map((item) => ({
                id: String(
                    item?.id || ""
                ).trim(),

                qty: Number(
                    item?.qty || 0
                ),
            }));

        if (
            normalizedItems.some(
                (item) =>
                    !item.id ||
                    !Number.isInteger(item.qty) ||
                    item.qty <= 0
            )
        ) {
            throw new HttpsError(
                "invalid-argument",
                "Itens do carrinho inválidos."
            );
        }

        const db = getFirestore();

        try {
            // ========================================================
            // BUSCA OS PRODUTOS REAIS NO FIRESTORE
            // ========================================================

            const productRefs =
                normalizedItems.map(
                    (item) =>
                        db
                            .collection("products")
                            .doc(item.id)
                );

            const productDocs =
                await db.getAll(
                    ...productRefs
                );

            let pesoTotal = 0;
            let alturaTotal = 0;
            let maiorLargura = 0;
            let maiorComprimento = 0;
            let valorTotalCarrinho = 0;

            // ========================================================
            // MONTA AS DIMENSÕES COM DADOS DO BANCO
            // ========================================================

            for (
                let i = 0;
                i < productDocs.length;
                i++
            ) {
                const productDoc =
                    productDocs[i];

                const cartItem =
                    normalizedItems[i];

                if (!productDoc.exists) {
                    throw new HttpsError(
                        "not-found",
                        "Produto não encontrado."
                    );
                }

                const product =
                    productDoc.data();

                const qty =
                    cartItem.qty;

                const price =
                    getEffectiveProductPrice(product);

                const weight =
                    Number(
                        product.weight || 0
                    );

                const height =
                    Number(
                        product.height || 0
                    );

                const width =
                    Number(
                        product.width || 0
                    );

                const length =
                    Number(
                        product.length || 0
                    );

                if (
                    !Number.isFinite(price) ||
                    price < 0
                ) {
                    throw new HttpsError(
                        "failed-precondition",
                        `Preço inválido para ${String(
                            product.name ||
                            "o produto"
                        )}.`
                    );
                }

                if (
                    !Number.isFinite(weight) ||
                    weight <= 0
                ) {
                    throw new HttpsError(
                        "failed-precondition",
                        `Peso inválido para ${String(
                            product.name ||
                            "o produto"
                        )}.`
                    );
                }

                if (
                    !Number.isFinite(height) ||
                    height <= 0 ||
                    !Number.isFinite(width) ||
                    width <= 0 ||
                    !Number.isFinite(length) ||
                    length <= 0
                ) {
                    throw new HttpsError(
                        "failed-precondition",
                        `Dimensões inválidas para ${String(
                            product.name ||
                            "o produto"
                        )}.`
                    );
                }

                pesoTotal +=
                    weight * qty;

                alturaTotal +=
                    height * qty;

                maiorLargura =
                    Math.max(
                        maiorLargura,
                        width
                    );

                maiorComprimento =
                    Math.max(
                        maiorComprimento,
                        length
                    );

                valorTotalCarrinho +=
                    price * qty;
            }

            // ========================================================
            // LIMITES MÍNIMOS PARA A API
            // ========================================================

            pesoTotal =
                Math.max(
                    0.1,
                    pesoTotal
                );

            alturaTotal =
                Math.max(
                    2,
                    alturaTotal
                );

            maiorLargura =
                Math.max(
                    11,
                    maiorLargura
                );

            maiorComprimento =
                Math.max(
                    16,
                    maiorComprimento
                );

            valorTotalCarrinho =
                Number(
                    valorTotalCarrinho.toFixed(
                        2
                    )
                );

            // ========================================================
            // PAYLOAD SUPERFRETE
            // ========================================================

            const payloadSuperFrete = {
                from: {
                    postal_code:
                        "21371270",
                },

                to: {
                    postal_code:
                        cep,
                },

                services:
                    "1,2",

                declared_value:
                    valorTotalCarrinho,

                package: {
                    weight:
                        pesoTotal,

                    height:
                        alturaTotal,

                    width:
                        maiorLargura,

                    length:
                        maiorComprimento,
                },
            };

            // ========================================================
            // CONSULTA SUPERFRETE
            // ========================================================

            const response =
                await axios.post(
                    "https://api.superfrete.com/api/v0/calculator",
                    payloadSuperFrete,
                    {
                        headers: {
                            Authorization:
                                `Bearer ${SUPERFRETE_TOKEN.value()}`,

                            "Content-Type":
                                "application/json",

                            Accept:
                                "application/json",
                        },
                    }
                );

            // ========================================================
            // SALVA A COTAÇÃO NO FIRESTORE
            // ========================================================

            const quoteRef =
                db
                    .collection(
                        "shippingQuotes"
                    )
                    .doc();

            const expiresAt =
                Timestamp.fromMillis(
                    Date.now() +
                    15 * 60 * 1000
                );

            await quoteRef.set({
                userId:
                    request.auth.uid,

                cepDestino:
                    cep,

                items:
                    normalizedItems,

                options:
                    response.data,

                expiresAt,

                createdAt:
                    Timestamp.now(),
            });

            return {
                quoteId:
                    quoteRef.id,

                options:
                    response.data,
            };

        } catch (error) {
            if (
                error instanceof HttpsError
            ) {
                throw error;
            }

            logger.error(
                "Erro ao calcular frete",
                {
                    message:
                        error?.message,

                    status:
                        error?.response?.status,

                    responseData:
                        error?.response?.data,

                    responseHeaders:
                        error?.response?.headers,

                    code:
                        error?.code,
                }
            );

            throw new HttpsError(
                "internal",
                "Falha ao conectar com a transportadora. Tente novamente."
            );
        }
    }
);


// ============================================================
// WEBHOOK MERCADO PAGO
// ============================================================

exports.webhookpagamento = onRequest(
    {
        region: "southamerica-east1",
        secrets: [
            MERCADOPAGO_ACCESS_TOKEN,
            MERCADOPAGO_WEBHOOK_SECRET,
        ],
    },
    async (req, res) => {
        if (req.method !== "POST") {
            return res.status(405).send("Método não permitido");
        }

        try {
            const notificationType =
                String(
                    req.body?.type ||
                    req.query?.type ||
                    ""
                );

            // Ignora notificações que não sejam de pagamento.
            if (notificationType !== "payment") {
                return res.status(200).send("Evento ignorado");
            }

            // --------------------------------------------------------
            // VALIDAÇÃO DA ASSINATURA
            // --------------------------------------------------------

            const signatureHeader =
                req.get("x-signature") || "";

            const requestId =
                req.get("x-request-id") || "";

            const dataId = String(
                req.query?.["data.id"] ||
                req.body?.data?.id ||
                ""
            ).trim().toLowerCase();

            const signatureParts = {};

            for (const part of signatureHeader.split(",")) {
                const [key, ...valueParts] = part.split("=");

                if (key && valueParts.length) {
                    signatureParts[key.trim()] =
                        valueParts.join("=").trim();
                }
            }

            const timestamp = signatureParts.ts;
            const receivedSignature = signatureParts.v1;

            if (
                !dataId ||
                !requestId ||
                !timestamp ||
                !receivedSignature ||
                !/^[a-f0-9]{64}$/i.test(receivedSignature)
            ) {
                logger.warn(
                    "Webhook recebido com assinatura incompleta."
                );

                return res.status(401).send("Assinatura inválida");
            }

            const manifest =
                `id:${dataId};request-id:${requestId};ts:${timestamp};`;

            const expectedSignature = crypto
                .createHmac(
                    "sha256",
                    MERCADOPAGO_WEBHOOK_SECRET.value()
                )
                .update(manifest)
                .digest("hex");

            const expectedBuffer = Buffer.from(
                expectedSignature,
                "hex"
            );

            const receivedBuffer = Buffer.from(
                receivedSignature,
                "hex"
            );

            if (
                expectedBuffer.length !== receivedBuffer.length ||
                !crypto.timingSafeEqual(
                    expectedBuffer,
                    receivedBuffer
                )
            ) {
                logger.warn(
                    "Assinatura do webhook não corresponde."
                );

                return res.status(401).send("Assinatura inválida");
            }

            // --------------------------------------------------------
            // CONSULTA O PAGAMENTO DIRETAMENTE NO MERCADO PAGO
            // --------------------------------------------------------

            const client = new MercadoPagoConfig({
                accessToken: MERCADOPAGO_ACCESS_TOKEN.value(),
            });

            const mpPayment = new Payment(client);

            const paymentInfo = await mpPayment.get({
                id: dataId,
            });

            const orderId = String(
                paymentInfo.external_reference || ""
            ).trim();

            if (!orderId) {
                logger.error(
                    "Pagamento sem external_reference.",
                    { paymentId: paymentInfo.id }
                );

                return res.status(200).send(
                    "Pagamento sem pedido associado"
                );
            }

            const db = getFirestore();

            const orderRef = db
                .collection("orders")
                .doc(orderId);

            const orderDoc = await orderRef.get();

            if (!orderDoc.exists) {
                logger.error(
                    "Pedido associado ao pagamento não encontrado.",
                    { orderId, paymentId: paymentInfo.id }
                );

                return res.status(500).send(
                    "Pedido não encontrado"
                );
            }

            const order = orderDoc.data();

            // --------------------------------------------------------
            // CONFERE IDENTIDADE E VALOR DO PAGAMENTO
            // --------------------------------------------------------

            const paymentAmount = Number(
                paymentInfo.transaction_amount
            );

            const orderAmount = Number(order.total);

            const paymentCurrency = String(
                paymentInfo.currency_id || ""
            ).toUpperCase();

            if (
                !Number.isFinite(paymentAmount) ||
                !Number.isFinite(orderAmount) ||
                Math.abs(paymentAmount - orderAmount) > 0.01 ||
                paymentCurrency !== "BRL"
            ) {
                await orderRef.update({
                    paymentReviewReason:
                        "payment_amount_or_currency_mismatch",

                    paymentReviewAt: Timestamp.now(),

                    receivedPaymentId: String(paymentInfo.id),
                });

                logger.error(
                    "Divergência de valor ou moeda no pagamento.",
                    {
                        orderId,
                        paymentAmount,
                        orderAmount,
                        paymentCurrency,
                    }
                );

                return res.status(200).send(
                    "Pagamento encaminhado para revisão"
                );
            }

            // Impede que outro pagamento seja associado ao mesmo pedido.
            if (
                order.paymentId &&
                String(order.paymentId) !==
                String(paymentInfo.id)
            ) {
                await orderRef.update({
                    paymentReviewReason:
                        "different_payment_id",

                    paymentReviewAt: Timestamp.now(),

                    receivedPaymentId: String(paymentInfo.id),
                });

                logger.error(
                    "Pedido recebeu um pagamento com ID diferente.",
                    {
                        orderId,
                        existingPaymentId: order.paymentId,
                        receivedPaymentId: paymentInfo.id,
                    }
                );

                return res.status(200).send(
                    "Pagamento encaminhado para revisão"
                );
            }

            // --------------------------------------------------------
            // PROCESSA O STATUS REAL DO PAGAMENTO
            // --------------------------------------------------------

            const paymentStatus = String(
                paymentInfo.status || ""
            ).toLowerCase();

            if (paymentStatus === "approved") {
                const result = await settleApprovedOrder(
                    orderId,
                    paymentInfo
                );

                logger.info(
                    "Resultado da confirmação do pagamento.",
                    {
                        orderId,
                        paymentId: paymentInfo.id,
                        result,
                    }
                );

                return res.status(200).send("Pagamento processado");
            }

            if (
                paymentStatus === "rejected" ||
                paymentStatus === "cancelled"
            ) {
                const result = await releaseOrderReservation(
                    orderId,
                    `payment_${paymentStatus}`,
                    paymentStatus,
                    "cancelled"
                );

                logger.info(
                    "Resultado da liberação da reserva.",
                    {
                        orderId,
                        paymentId: paymentInfo.id,
                        result,
                    }
                );

                return res.status(200).send("Reserva processada");
            }

            // Estornos e chargebacks exigem análise.
            // Não devolvemos estoque automaticamente.
            if (
                paymentStatus === "refunded" ||
                paymentStatus === "charged_back"
            ) {
                await orderRef.update({
                    paymentStatus,
                    paymentId: String(paymentInfo.id),
                    paymentReviewReason: paymentStatus,
                    paymentReviewAt: Timestamp.now(),
                });

                return res.status(200).send(
                    "Pagamento encaminhado para revisão"
                );
            }

            // --------------------------------------------------------
            // PAGAMENTOS PENDENTES OU EM PROCESSAMENTO
            // --------------------------------------------------------

            await db.runTransaction(async (transaction) => {
                const currentDoc =
                    await transaction.get(orderRef);

                if (!currentDoc.exists) {
                    return;
                }

                const currentOrder = currentDoc.data();

                // Não sobrescreve pedidos já liquidados ou revisados.
                if (
                    currentOrder.status !== "pending" ||
                    currentOrder.reservation?.status !== "active"
                ) {
                    return;
                }

                transaction.update(orderRef, {
                    paymentId: String(paymentInfo.id),
                    paymentStatus,
                    paymentDetail: String(
                        paymentInfo.status_detail || ""
                    ),
                    paymentUpdatedAt: Timestamp.now(),
                });
            });

            return res.status(200).send(
                "Status do pagamento atualizado"
            );

        } catch (error) {
            logger.error(
                "Erro ao processar webhook do Mercado Pago.",
                {
                    message: error?.message,
                    status: error?.status,
                    code: error?.code,
                }
            );

            // Erros transitórios devem permitir nova tentativa.
            return res.status(500).send(
                "Erro ao processar notificação"
            );
        }
    }
);


// ============================================================
// RECONCILIAÇÃO AUTOMÁTICA DE PAGAMENTOS E RESERVAS
// Executada a cada 5 minutos
// ============================================================

async function getPaymentForReconciliation(order) {
    const token = MERCADOPAGO_ACCESS_TOKEN.value();

    const headers = {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
    };

    const paymentId = String(order.paymentId || "").trim();

    // Se já temos o ID, consulta diretamente.
    if (paymentId) {
        const response = await axios.get(
            `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
            {
                headers,
                timeout: 15000,
            }
        );

        return {
            payment: response.data,
            multiple: false,
        };
    }

    // Sem ID: procura pelo ID do pedido usado como external_reference.
    const orderId = String(order.id || "").trim();

    if (!orderId) {
        throw new Error("ORDER_ID_NOT_AVAILABLE");
    }

    const createdAt =
        order.reservation?.createdAt ||
        order.createdAt;

    const beginDate = createdAt?.toDate
        ? new Date(
            createdAt.toDate().getTime() - 5 * 60 * 1000
        ).toISOString()
        : new Date(
            Date.now() - 24 * 60 * 60 * 1000
        ).toISOString();

    const response = await axios.get(
        "https://api.mercadopago.com/v1/payments/search",
        {
            headers,
            timeout: 15000,
            params: {
                sort: "date_created",
                criteria: "desc",
                external_reference: orderId,
                range: "date_created",
                begin_date: beginDate,
                end_date: new Date().toISOString(),
                limit: 50,
                offset: 0,
            },
        }
    );

    const results = Array.isArray(response.data?.results)
        ? response.data.results
        : [];

    const matchingPayments = results.filter(
        (payment) =>
            String(payment.external_reference || "").trim() === orderId
    );

    const total = Number(response.data?.paging?.total || 0);

    if (
        matchingPayments.length > 1 ||
        total > 1
    ) {
        return {
            payment: null,
            multiple: true,
        };
    }

    return {
        payment: matchingPayments[0] || null,
        multiple: false,
    };
}


// ============================================================
// ENVIA PEDIDOS COM DIVERGÊNCIAS PARA REVISÃO MANUAL
// ============================================================

async function markPaymentForManualReview(
    orderId,
    reason,
    paymentInfo = null
) {
    const db = getFirestore();

    const orderRef = db
        .collection("orders")
        .doc(orderId);

    return db.runTransaction(async (transaction) => {
        const orderDoc = await transaction.get(orderRef);

        if (!orderDoc.exists) {
            return false;
        }

        const order = orderDoc.data();

        if (
            order.reservation?.status !== "active" ||
            order.status === "paid"
        ) {
            return false;
        }

        const updates = {
            status: "payment_review_required",
            "reservation.status": "review_required",
            "reservation.reviewReason": reason,
            "reservation.reviewAt": Timestamp.now(),
            paymentReviewReason: reason,
            paymentReviewAt: Timestamp.now(),
        };

        if (paymentInfo?.id) {
            updates.receivedPaymentId =
                String(paymentInfo.id);
        }

        transaction.update(orderRef, updates);

        return true;
    });
}


// ============================================================
// REGISTRA AUSÊNCIA DE PAGAMENTO
// ============================================================

async function registerPaymentNotFound(orderId) {
    const db = getFirestore();

    const orderRef = db
        .collection("orders")
        .doc(orderId);

    const now = Date.now();

    const minimumIntervalMs = 4 * 60 * 1000;
    const minimumGraceMs = 30 * 60 * 1000;
    const requiredMisses = 3;

    return db.runTransaction(async (transaction) => {
        const orderDoc = await transaction.get(orderRef);

        if (!orderDoc.exists) {
            return {
                shouldRelease: false,
                reason: "order_not_found",
            };
        }

        const order = orderDoc.data();

        if (
            order.reservation?.status !== "active" ||
            order.status !== "pending"
        ) {
            return {
                shouldRelease: false,
                reason: "reservation_not_active",
            };
        }

        const expiresAt =
            order.reservation?.expiresAt?.toMillis?.();

        if (
            !expiresAt ||
            now < expiresAt
        ) {
            return {
                shouldRelease: false,
                reason: "reservation_not_expired",
            };
        }

        const reconciliation =
            order.reconciliation || {};

        const lastNotFoundAt =
            reconciliation.lastNotFoundAt?.toMillis?.() || 0;

        let notFoundCount = Number(
            reconciliation.notFoundCount || 0
        );

        // Evita incrementar várias vezes na mesma janela.
        if (
            now - lastNotFoundAt >= minimumIntervalMs
        ) {
            notFoundCount += 1;

            transaction.update(orderRef, {
                "reconciliation.notFoundCount":
                    notFoundCount,

                "reconciliation.lastNotFoundAt":
                    Timestamp.now(),

                "reconciliation.lastAttemptAt":
                    Timestamp.now(),
            });
        }

        const gracePeriodPassed =
            now - expiresAt >= minimumGraceMs;

        return {
            shouldRelease:
                notFoundCount >= requiredMisses &&
                gracePeriodPassed,

            notFoundCount,
            gracePeriodPassed,
        };
    });
}

// ============================================================
// AGENDA A PRÓXIMA TENTATIVA DE RECONCILIAÇÃO
// ============================================================

async function scheduleNextReconciliationAttempt(orderId) {
    const db = getFirestore();

    const orderRef = db
        .collection("orders")
        .doc(orderId);

    const now = Date.now();

    const nextAttemptAt = Timestamp.fromMillis(
        now + 5 * 60 * 1000
    );

    return db.runTransaction(async (transaction) => {
        const orderDoc = await transaction.get(orderRef);

        if (!orderDoc.exists) {
            return false;
        }

        const order = orderDoc.data();

        const expiresAt =
            order.reservation?.expiresAt?.toMillis?.();

        if (
            order.reservation?.status !== "active" ||
            order.status !== "pending" ||
            !expiresAt ||
            now < expiresAt
        ) {
            return false;
        }

        transaction.update(orderRef, {
            "reconciliation.nextAttemptAt": nextAttemptAt,
            "reconciliation.lastAttemptAt": Timestamp.fromMillis(now),
        });

        return true;
    });
}

// ============================================================
// PROCESSA UM PEDIDO EXPIRADO
// ============================================================

async function reconcileExpiredOrder(orderId, orderData) {
    const db = getFirestore();

    const orderRef = db
        .collection("orders")
        .doc(orderId);

    const scheduled =
        await scheduleNextReconciliationAttempt(orderId);

    if (!scheduled) {
        return {
            processed: false,
            reason: "order_not_eligible",
        };
    }

    const order = {
        ...orderData,
        id: orderId,
    };

    const expiresAt =
        order.reservation?.expiresAt?.toMillis?.();

    if (
        !expiresAt ||
        Date.now() < expiresAt
    ) {
        return {
            processed: false,
            reason: "reservation_not_expired",
        };
    }

    // Consulta o estado real no Mercado Pago.
    const result = await getPaymentForReconciliation(order);

    if (result.multiple) {
        await markPaymentForManualReview(
            orderId,
            "multiple_payments_found"
        );

        logger.error(
            "Mais de um pagamento encontrado para o pedido.",
            { orderId }
        );

        return {
            processed: false,
            reason: "multiple_payments_found",
        };
    }

    const paymentInfo = result.payment;

    // Nenhum pagamento localizado.
    if (!paymentInfo) {
        const missingResult =
            await registerPaymentNotFound(orderId);

        if (!missingResult.shouldRelease) {
            return {
                processed: false,
                reason: "payment_not_found_waiting",
                notFoundCount:
                    missingResult.notFoundCount || 0,
            };
        }

        const releaseResult =
            await releaseOrderReservation(
                orderId,
                "payment_not_found_after_grace_period",
                "not_found",
                "cancelled"
            );

        logger.info(
            "Reserva liberada após ausência confirmada de pagamento.",
            {
                orderId,
                releaseResult,
            }
        );

        return {
            processed: true,
            result: releaseResult,
        };
    }

    // Confere se o pagamento realmente pertence ao pedido.
    if (
        String(paymentInfo.external_reference || "").trim() !==
        orderId
    ) {
        await markPaymentForManualReview(
            orderId,
            "payment_external_reference_mismatch",
            paymentInfo
        );

        return {
            processed: false,
            reason: "external_reference_mismatch",
        };
    }

    // Confere valor e moeda antes de qualquer movimentação.
    const paymentAmount = Number(
        paymentInfo.transaction_amount
    );

    const orderAmount = Number(order.total);

    const paymentCurrency = String(
        paymentInfo.currency_id || ""
    ).toUpperCase();

    if (
        !Number.isFinite(paymentAmount) ||
        !Number.isFinite(orderAmount) ||
        Math.abs(paymentAmount - orderAmount) > 0.01 ||
        paymentCurrency !== "BRL"
    ) {
        await markPaymentForManualReview(
            orderId,
            "payment_amount_or_currency_mismatch",
            paymentInfo
        );

        return {
            processed: false,
            reason: "payment_amount_or_currency_mismatch",
        };
    }

    // Confere se o pedido já possui outro pagamento associado.
    if (
        order.paymentId &&
        String(order.paymentId) !== String(paymentInfo.id)
    ) {
        await markPaymentForManualReview(
            orderId,
            "different_payment_id",
            paymentInfo
        );

        return {
            processed: false,
            reason: "different_payment_id",
        };
    }

    const paymentStatus = String(
        paymentInfo.status || ""
    ).toLowerCase();

    // Pagamento aprovado: consome a reserva.
    if (paymentStatus === "approved") {
        const settlementResult =
            await settleApprovedOrder(
                orderId,
                paymentInfo
            );

        logger.info(
            "Pagamento aprovado reconciliado.",
            {
                orderId,
                paymentId: paymentInfo.id,
                settlementResult,
            }
        );

        return {
            processed: true,
            result: settlementResult,
        };
    }

    // Pagamento já rejeitado ou cancelado.
    if (
        paymentStatus === "rejected" ||
        paymentStatus === "cancelled"
    ) {
        const releaseResult =
            await releaseOrderReservation(
                orderId,
                `payment_${paymentStatus}`,
                paymentStatus,
                "cancelled"
            );

        return {
            processed: true,
            result: releaseResult,
        };
    }

    // Estorno ou contestação: nunca liberar automaticamente.
    if (
        paymentStatus === "refunded" ||
        paymentStatus === "charged_back" ||
        paymentStatus === "in_mediation"
    ) {
        await markPaymentForManualReview(
            orderId,
            `payment_${paymentStatus}`,
            paymentInfo
        );

        return {
            processed: false,
            reason: `payment_${paymentStatus}`,
        };
    }

    // Pagamento pendente: solicita cancelamento.
    if (
        paymentStatus === "pending" ||
        paymentStatus === "in_process" ||
        paymentStatus === "authorized"
    ) {
        const paymentId = String(paymentInfo.id);

        try {
            await axios.put(
                `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
                {
                    status: "cancelled",
                },
                {
                    headers: {
                        Authorization:
                            `Bearer ${MERCADOPAGO_ACCESS_TOKEN.value()}`,

                        "Content-Type": "application/json",
                    },

                    timeout: 15000,
                }
            );
        } catch (error) {
            // A tentativa pode falhar porque o pagamento
            // mudou de estado durante a operação.
            // Consultamos novamente antes de decidir.
            logger.warn(
                "Não foi possível confirmar o cancelamento imediatamente.",
                {
                    orderId,
                    paymentId,
                    status: error?.response?.status,
                }
            );
        }

        // Confirma o estado diretamente na API.
        const confirmation = await axios.get(
            `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
            {
                headers: {
                    Authorization:
                        `Bearer ${MERCADOPAGO_ACCESS_TOKEN.value()}`,
                },

                timeout: 15000,
            }
        );

        const confirmedPayment = confirmation.data;

        const confirmedStatus = String(
            confirmedPayment.status || ""
        ).toLowerCase();

        if (
            confirmedStatus === "approved"
        ) {
            const settlementResult =
                await settleApprovedOrder(
                    orderId,
                    confirmedPayment
                );

            return {
                processed: true,
                result: settlementResult,
            };
        }

        if (
            confirmedStatus === "cancelled" ||
            confirmedStatus === "rejected"
        ) {
            const releaseResult =
                await releaseOrderReservation(
                    orderId,
                    `payment_${confirmedStatus}`,
                    confirmedStatus,
                    "cancelled"
                );

            return {
                processed: true,
                result: releaseResult,
            };
        }

        // Se o Mercado Pago ainda não confirmou o cancelamento,
        // a reserva permanece ativa para nova tentativa.
        return {
            processed: false,
            reason: "payment_cancellation_not_confirmed",
            paymentStatus: confirmedStatus,
        };
    }

    // Qualquer status desconhecido permanece para nova análise.
    logger.warn(
        "Status de pagamento não tratado pela reconciliação.",
        {
            orderId,
            paymentId: paymentInfo.id,
            paymentStatus,
        }
    );

    return {
        processed: false,
        reason: "unhandled_payment_status",
        paymentStatus,
    };
}


// ============================================================
// AGENDAMENTO DA RECONCILIAÇÃO
// ============================================================

exports.reconciliarPagamentos = onSchedule(
    {
        schedule: "every 5 minutes",
        timeZone: "America/Sao_Paulo",
        region: "southamerica-east1",
        secrets: [MERCADOPAGO_ACCESS_TOKEN],

        timeoutSeconds: 540,
        memory: "512MiB",
        maxInstances: 1,
    },
    async () => {
        const db = getFirestore();
        const now = Timestamp.now();

        const pageSize = 8;
        const maxOrdersPerExecution = 8;

        let lastDocument = null;
        let processedCount = 0;
        let errorCount = 0;

        logger.info(
            "Iniciando reconciliação de pagamentos."
        );

        while (
            processedCount < maxOrdersPerExecution
        ) {
            let query = db
                .collection("orders")
                .where(
                    "reservation.status",
                    "==",
                    "active"
                )
                .where(
                    "reservation.expiresAt",
                    "<=",
                    now
                )
                .orderBy(
                    "reservation.expiresAt",
                    "asc"
                )
                .limit(pageSize);

            if (lastDocument) {
                query = query.startAfter(lastDocument);
            }

            const snapshot = await query.get();

            if (snapshot.empty) {
                break;
            }

            for (const orderDoc of snapshot.docs) {
                try {
                    await reconcileExpiredOrder(
                        orderDoc.id,
                        orderDoc.data()
                    );
                } catch (error) {
                    errorCount += 1;

                    logger.error(
                        "Erro ao reconciliar pedido.",
                        {
                            orderId: orderDoc.id,
                            message: error?.message,
                            status: error?.response?.status,
                            responseData:
                                error?.response?.data,
                        }
                    );
                }

                processedCount += 1;
            }

            lastDocument =
                snapshot.docs[snapshot.docs.length - 1];

            if (
                snapshot.size < pageSize ||
                processedCount >= maxOrdersPerExecution
            ) {
                break;
            }
        }

        logger.info(
            "Reconciliação finalizada.",
            {
                processedCount,
                errorCount,
            }
        );
    }
);



// ============================================================
// VALIDAÇÃO DE CUPOM
// ============================================================

exports.validarcupom = onCall(
    {
        region: "southamerica-east1",
    },
    async (request) => {
        if (!request.auth) {
            throw new HttpsError(
                "unauthenticated",
                "Precisa estar autenticado."
            );
        }

        const {
            codigo,
            items,
        } = request.data || {};

        const couponCode =
            String(codigo || "")
                .trim()
                .toUpperCase()
                .slice(0, 50);

        if (!couponCode) {
            throw new HttpsError(
                "invalid-argument",
                "Código não informado."
            );
        }

        if (
            !Array.isArray(items) ||
            items.length === 0
        ) {
            throw new HttpsError(
                "invalid-argument",
                "Carrinho vazio."
            );
        }

        const normalizedItems =
            items.map((item) => ({
                id: String(
                    item?.id || ""
                ).trim(),

                qty: Number(
                    item?.qty || 0
                ),
            }));

        if (
            normalizedItems.some(
                (item) =>
                    !item.id ||
                    !Number.isInteger(item.qty) ||
                    item.qty <= 0 ||
                    item.qty > 99
            )
        ) {
            throw new HttpsError(
                "invalid-argument",
                "Itens do carrinho inválidos."
            );
        }

        const db = getFirestore();

        try {
            // ========================================================
            // BUSCA OS PRODUTOS REAIS
            // ========================================================

            const productRefs =
                normalizedItems.map(
                    (item) =>
                        db
                            .collection("products")
                            .doc(item.id)
                );

            const productDocs =
                await db.getAll(
                    ...productRefs
                );

            let subtotalAmount = 0;

            // ========================================================
            // CALCULA SUBTOTAL COM PREÇO DO FIRESTORE
            // ========================================================

            for (
                let i = 0;
                i < productDocs.length;
                i++
            ) {
                const productDoc =
                    productDocs[i];

                const cartItem =
                    normalizedItems[i];

                if (!productDoc.exists) {
                    throw new HttpsError(
                        "not-found",
                        "Produto não encontrado."
                    );
                }

                const product =
                    productDoc.data();

                const price =
                    getEffectiveProductPrice(product);

                if (
                    !Number.isFinite(price) ||
                    price < 0
                ) {
                    throw new HttpsError(
                        "failed-precondition",
                        `Preço inválido para ${String(
                            product.name ||
                            "o produto"
                        )}.`
                    );
                }

                subtotalAmount +=
                    price *
                    cartItem.qty;
            }

            subtotalAmount =
                Number(
                    subtotalAmount.toFixed(
                        2
                    )
                );

            // ========================================================
            // BUSCA CUPOM
            // ========================================================

            const couponRef =
                db
                    .collection("coupons")
                    .doc(couponCode);

            const couponSnap =
                await couponRef.get();

            if (!couponSnap.exists) {
                throw new HttpsError(
                    "not-found",
                    "Cupom inválido ou inexistente."
                );
            }

            const coupon =
                couponSnap.data();

            const ativo =
                coupon.ativo !== false;

            const usado =
                Number(
                    coupon.usado || 0
                );

            const limiteUso =
                Number(
                    coupon.limiteUso || 0
                );

            const valorMinimo =
                Number(
                    coupon.valorMinimo || 0
                );

            if (!ativo) {
                throw new HttpsError(
                    "failed-precondition",
                    "Este cupom está desativado."
                );
            }

            if (
                !Number.isFinite(
                    limiteUso
                ) ||
                limiteUso < 1
            ) {
                throw new HttpsError(
                    "failed-precondition",
                    "Este cupom possui um limite de usos inválido."
                );
            }

            if (
                usado >= limiteUso
            ) {
                throw new HttpsError(
                    "failed-precondition",
                    "Este cupom já atingiu o limite de usos."
                );
            }

            if (
                !Number.isFinite(
                    valorMinimo
                ) ||
                valorMinimo < 0
            ) {
                throw new HttpsError(
                    "failed-precondition",
                    "Valor mínimo do cupom inválido."
                );
            }

            if (
                subtotalAmount <
                valorMinimo
            ) {
                throw new HttpsError(
                    "failed-precondition",
                    `O valor mínimo para usar este cupom é R$ ${valorMinimo.toFixed(2)}.`
                );
            }

            // ========================================================
            // CALCULA DESCONTO
            // ========================================================

            const valorCupom =
                Number(
                    coupon.valor || 0
                );

            if (
                !Number.isFinite(
                    valorCupom
                ) ||
                valorCupom < 0
            ) {
                throw new HttpsError(
                    "failed-precondition",
                    "Valor do cupom inválido."
                );
            }

            let desconto = 0;

            if (
                coupon.tipo ===
                "fixo"
            ) {
                desconto =
                    valorCupom;

            } else if (
                coupon.tipo ===
                "percentual"
            ) {
                desconto =
                    subtotalAmount *
                    (
                        valorCupom /
                        100
                    );

            } else {
                throw new HttpsError(
                    "failed-precondition",
                    "Tipo de cupom inválido."
                );
            }

            // Nunca permite desconto maior que o subtotal.
            desconto =
                Math.min(
                    Math.max(
                        0,
                        desconto
                    ),
                    subtotalAmount
                );

            desconto =
                Number(
                    desconto.toFixed(
                        2
                    )
                );

            return {
                codigo:
                    couponSnap.id,

                desconto,

                tipo:
                    coupon.tipo,

                subtotal:
                    subtotalAmount,
            };

        } catch (error) {
            logger.error(
                "Erro ao validar cupom",
                {
                    code:
                        error?.code,

                    message:
                        error?.message,
                }
            );

            if (
                error instanceof HttpsError
            ) {
                throw error;
            }

            throw new HttpsError(
                "internal",
                "Não foi possível validar o cupom."
            );
        }
    }
);