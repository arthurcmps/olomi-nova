const { onCall, onRequest, HttpsError } = require("firebase-functions/v2/https");
const { logger } = require("firebase-functions");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, Timestamp, FieldValue } = require("firebase-admin/firestore");
const axios = require("axios");
const { MercadoPagoConfig, Payment } = require("mercadopago");
const { onDocumentWritten } = require("firebase-functions/v2/firestore");

initializeApp();

// ============================================================
// FIREBASE SECRETS
// ============================================================

const MERCADOPAGO_ACCESS_TOKEN = defineSecret("MERCADOPAGO_ACCESS_TOKEN");
//const MERCADOPAGO_WEBHOOK_ACCESS_TOKEN = defineSecret("MERCADOPAGO_WEBHOOK_ACCESS_TOKEN");
const SUPERFRETE_TOKEN = defineSecret("SUPERFRETE_TOKEN");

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
        } = request.data;

        if (!items || items.length === 0) {
            throw new HttpsError(
                "invalid-argument",
                "Carrinho vazio."
            );
        }

        if (!payment || !payment.payment_method_id) {
            throw new HttpsError(
                "invalid-argument",
                "Dados de pagamento ausentes."
            );
        }

        const db = getFirestore();
        let subtotalAmount = 0;

        try {
            const result = await db.runTransaction(
                async (transaction) => {
                    // 1. Leituras e validações de estoque
                    const productRefs = items.map((item) =>
                        db.collection("products").doc(item.id)
                    );

                    const productDocs = await transaction.getAll(
                        ...productRefs
                    );

                    let cupomDoc = null;
                    let cupomRef = null;

                    if (cupom && cupom.codigo) {
                        cupomRef = db
                            .collection("coupons")
                            .doc(cupom.codigo);

                        cupomDoc = await transaction.get(cupomRef);
                    }

                    const itemsForOrder = [];
                    const stockUpdates = [];

                    for (let i = 0; i < productDocs.length; i++) {
                        const productDoc = productDocs[i];
                        const item = items[i];

                        if (!productDoc.exists) {
                            throw new HttpsError(
                                "not-found",
                                "Produto não encontrado."
                            );
                        }

                        const productData = productDoc.data();
                        const requestedQty = Number(item.qty);

                        if (productData.stock < requestedQty) {
                            throw new HttpsError(
                                "failed-precondition",
                                "Stock insuficiente."
                            );
                        }

                        subtotalAmount +=
                            productData.price * requestedQty;

                        itemsForOrder.push({
                            id: productDoc.id,
                            name: productData.name,
                            price: productData.price,
                            qty: requestedQty,
                        });

                        stockUpdates.push({
                            ref: productDoc.ref,
                            newStock:
                                productData.stock - requestedQty,
                        });
                    }

                    // ====================================================
                    // VALIDAÇÃO DO FRETE
                    // ====================================================

                    const quoteId = String(shipping?.quoteId || "").trim();
                    const selectedShippingMethod = String(
                        shipping?.method || ""
                    ).trim();

                    if (!quoteId || !selectedShippingMethod) {
                        throw new HttpsError(
                            "invalid-argument",
                            "Frete não selecionado."
                        );
                    }

                    const quoteRef = db
                        .collection("shippingQuotes")
                        .doc(quoteId);

                    const quoteDoc = await transaction.get(quoteRef);

                    if (!quoteDoc.exists) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Cotação de frete não encontrada ou expirada."
                        );
                    }

                    const quote = quoteDoc.data();

                    if (quote.userId !== userId) {
                        throw new HttpsError(
                            "permission-denied",
                            "Cotação de frete inválida."
                        );
                    }

                    if (
                        quote.expiresAt &&
                        quote.expiresAt.toMillis() < Date.now()
                    ) {
                        throw new HttpsError(
                            "failed-precondition",
                            "A cotação de frete expirou."
                        );
                    }

                    const selectedOption = (quote.options || []).find(
                        (option) => option.name === selectedShippingMethod
                    );

                    if (!selectedOption) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Opção de frete inválida."
                        );
                    }

                    const freteCusto = Number(selectedOption.price || 0);

                    if (!Number.isFinite(freteCusto) || freteCusto < 0) {
                        throw new HttpsError(
                            "failed-precondition",
                            "Valor de frete inválido."
                        );
                    }

                    let valorDesconto = 0;
                    let cupomValidoParaUso = false;

                    if (cupomDoc && cupomDoc.exists) {
                        const cupomData = cupomDoc.data();

                        if (
                            cupomData.ativo &&
                            cupomData.usado < cupomData.limiteUso &&
                            subtotalAmount >= cupomData.valorMinimo
                        ) {
                            valorDesconto = cupom.desconto;
                            cupomValidoParaUso = true;
                        }
                    }

                    const valorTotalFinal =
                        subtotalAmount -
                        valorDesconto +
                        freteCusto;

                    const orderRef = db.collection("orders").doc();

                    // ====================================================
                    // MERCADO PAGO
                    // ====================================================

                    const client = new MercadoPagoConfig({
                        accessToken:
                            MERCADOPAGO_ACCESS_TOKEN.value(),
                    });

                    const mpPayment = new Payment(client);

                    // Monta o pacote sem campos vazios
                    const paymentBody = {
                        transaction_amount:
                            Number(valorTotalFinal.toFixed(2)),
                        description: "Compra na Olomi",
                        installments:
                            Number(payment.installments || 1),
                        payment_method_id:
                            payment.payment_method_id,
                        payer: {
                            email:
                                payment.payer?.email ||
                                customer.email,
                        },
                        external_reference: orderRef.id,
                    };

                    // Token do cartão, quando existir
                    if (payment.token) {
                        paymentBody.token = payment.token;
                    }

                    // CPF/CNPJ, quando existir
                    if (
                        payment.payer?.identification &&
                        payment.payer.identification.number
                    ) {
                        paymentBody.payer.identification =
                            payment.payer.identification;
                    }

                    // Emissor do cartão, quando existir
                    if (
                        payment.issuer_id &&
                        payment.issuer_id !== "" &&
                        payment.issuer_id !== null
                    ) {
                        paymentBody.issuer_id =
                            payment.issuer_id;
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
                        console.error(
                            "📦 PACOTE ENVIADO AO MP:",
                            JSON.stringify(
                                paymentBody,
                                null,
                                2
                            )
                        );

                        let detalhesErro = mpError.message;

                        if (
                            mpError.cause &&
                            mpError.cause.length > 0
                        ) {
                            detalhesErro =
                                JSON.stringify(mpError.cause);
                        }

                        console.error(
                            "❌ MOTIVO REAL DA RECUSA:",
                            detalhesErro
                        );

                        throw new HttpsError(
                            "aborted",
                            `O Mercado Pago bloqueou por este motivo: ${detalhesErro}`
                        );
                    }

                    // ====================================================
                    // ATUALIZAÇÃO DEFINITIVA NO BANCO
                    // ====================================================

                    stockUpdates.forEach((update) => {
                        transaction.update(update.ref, {
                            stock: update.newStock,
                        });
                    });

                    if (cupomValidoParaUso) {
                        transaction.update(cupomRef, {
                            usado:
                                cupomDoc.data().usado + 1,
                        });
                    }

                    transaction.set(orderRef, {
                        userId,
                        items: itemsForOrder,
                        subtotal: subtotalAmount,
                        desconto: valorDesconto,
                        cupomUsado:
                            cupomValidoParaUso
                                ? cupom.codigo
                                : null,
                        shipping:
                            shipping || {
                                method: "Nenhum",
                                cost: 0,
                            },
                        total: valorTotalFinal,
                        customer: customer || {},
                        status:
                            mpResponse.status === "approved"
                                ? "paid"
                                : "pending",
                        paymentId: mpResponse.id,
                        createdAt: Timestamp.now(),
                    });

                    return {
                        status: "success",
                        orderId: orderRef.id,
                        paymentResponse: mpResponse,
                    };
                }
            );

            return result;
        } catch (error) {
            console.error(
                "ERRO CAPTURADO NO BACKEND:",
                error
            );

            if (error.code) {
                throw new HttpsError(
                    error.code,
                    error.message
                );
            }

            throw new HttpsError(
                "internal",
                error.message ||
                    "Erro interno do servidor."
            );
        }
    }
);

// ============================================================
// CÁLCULO DE FRETE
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
        const { cepDestino, items } = request.data;

        if (
            !cepDestino ||
            !items ||
            items.length === 0
        ) {
            throw new HttpsError(
                "invalid-argument",
                "CEP e itens são obrigatórios."
            );
        }

        let pesoTotal = 0;
        let alturaTotal = 0;
        let maiorLargura = 0;
        let maiorComprimento = 0;
        let valorTotalCarrinho = 0;

        items.forEach((item) => {
            const qty = item.qty || 1;

            pesoTotal +=
                (parseFloat(item.weight) || 0.5) *
                qty;

            alturaTotal +=
                (parseFloat(item.height) || 15) *
                qty;

            maiorLargura = Math.max(
                maiorLargura,
                parseFloat(item.width) || 20
            );

            maiorComprimento = Math.max(
                maiorComprimento,
                parseFloat(item.length) || 20
            );

            valorTotalCarrinho +=
                (parseFloat(item.price) || 0) *
                qty;
        });

        const payloadSuperFrete = {
            from: {
                postal_code: "21371270",
            },

            to: {
                postal_code:
                    cepDestino.replace(/\D/g, ""),
            },

            services: "1,2",

            declared_value:
                valorTotalCarrinho,

            package: {
                weight: Math.max(
                    0.1,
                    pesoTotal
                ),

                height: Math.max(
                    2,
                    alturaTotal
                ),

                width: Math.max(
                    11,
                    maiorLargura
                ),

                length: Math.max(
                    16,
                    maiorComprimento
                ),
            },
        };

        try {
            const response = await axios.post(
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

            const db = getFirestore();

            const quoteRef = db
                .collection("shippingQuotes")
                .doc();

            const expiresAt = Timestamp.fromMillis(
                Date.now() + 15 * 60 * 1000
            );

            await quoteRef.set({
                userId: request.auth?.uid || null,
                cepDestino:
                    cepDestino.replace(/\D/g, ""),
                items,
                options: response.data,
                expiresAt,
                createdAt: Timestamp.now(),
            });

            return {
                quoteId: quoteRef.id,
                options: response.data,
            };
        } catch (error) {
            console.error(
                "ERRO AO CALCULAR FRETE:",
                error
            );

            throw new HttpsError(
                "internal",
                "Falha ao conectar com a transportadora. Tente novamente."
            );
        }
            throw new HttpsError(
                "internal",
                "Falha ao conectar com a transportadora. Tente novamente."
            );
        
    }
);

// ============================================================
// WEBHOOK MERCADO PAGO
// ============================================================

/*exports.webhookpagamento = onRequest(
    {
        region: "southamerica-east1",
        secrets: [
            MERCADOPAGO_WEBHOOK_ACCESS_TOKEN,
        ],
    },
    async (req, res) => {
        if (req.method !== "POST") {
            return res
                .status(405)
                .send("Método não permitido");
        }

        try {
            const {
                type,
                data,
                action,
            } = req.body;

            const isPayment =
                type === "payment" ||
                action?.startsWith("payment");

            const paymentId = data?.id;

            if (isPayment && paymentId) {
                const client =
                    new MercadoPagoConfig({
                        accessToken:
                            MERCADOPAGO_WEBHOOK_ACCESS_TOKEN.value(),
                    });

                const payment =
                    new Payment(client);

                const paymentInfo =
                    await payment.get({
                        id: paymentId,
                    });

                if (
                    paymentInfo.status === "approved"
                ) {
                    const orderId =
                        paymentInfo.external_reference;

                    if (orderId) {
                        const db =
                            getFirestore();

                        await db
                            .collection("orders")
                            .doc(orderId)
                            .update({
                                status: "paid",
                                paymentId:
                                    paymentInfo.id,
                                paidAt:
                                    Timestamp.now(),
                            });
                    }
                }
            }

            res.status(200).send("OK");
        } catch (error) {
            res.status(500).send("Erro interno");
        }
    }
);*/

// ============================================================
// VALIDAÇÃO DE CUPOM
// ============================================================

exports.validarcupom = onCall(
    {
        region: "southamerica-east1",
    },
    async (request) => {
        const {
            codigo,
            subtotal,
        } = request.data;

        if (!codigo) {
            throw new HttpsError(
                "invalid-argument",
                "Código não informado."
            );
        }

        const db = getFirestore();

        const cupomSnap =
            await db
                .collection("coupons")
                .doc(codigo.toUpperCase())
                .get();

        if (!cupomSnap.exists) {
            throw new HttpsError(
                "not-found",
                "Cupom inválido ou inexistente."
            );
        }

        const cupom =
            cupomSnap.data();

        if (cupom.ativo === false) {
            throw new HttpsError(
                "failed-precondition",
                "Este cupom está desativado."
            );
        }

        if (
            cupom.usado >=
            cupom.limiteUso
        ) {
            throw new HttpsError(
                "failed-precondition",
                "Este cupom já atingiu o limite de usos."
            );
        }

        if (
            subtotal <
            cupom.valorMinimo
        ) {
            throw new HttpsError(
                "failed-precondition",
                `O valor mínimo para usar este cupom é R$ ${cupom.valorMinimo.toFixed(2)}.`
            );
        }

        const valorDesconto =
            cupom.tipo === "fixo"
                ? parseFloat(cupom.valor)
                : subtotal *
                  (parseFloat(cupom.valor) /
                      100);

        return {
            codigo: cupomSnap.id,
            desconto: valorDesconto,
            tipo: cupom.tipo,
        };
    }
);