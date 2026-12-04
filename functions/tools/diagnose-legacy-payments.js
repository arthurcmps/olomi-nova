const {
    initializeApp,
    applicationDefault,
} = require("firebase-admin/app");

const { getFirestore } = require("firebase-admin/firestore");
const axios = require("axios");

initializeApp({
    credential: applicationDefault(),
    projectId: "olomi-428be",
});

async function main() {
    const token = process.env.MERCADOPAGO_ACCESS_TOKEN;

    if (!token) {
        throw new Error("TOKEN_NOT_AVAILABLE");
    }

    const db = getFirestore();
    const snapshot = await db.collection("orders").get();

    const pendingOrders = snapshot.docs.filter(
        (doc) => doc.data().status === "pending"
    );

    console.log("\n=== DIAGNÓSTICO DOS PAGAMENTOS LEGADOS ===");
    console.log("Pedidos pendentes encontrados:", pendingOrders.length);

    for (const doc of pendingOrders) {
        const order = doc.data();
        const paymentId = String(order.paymentId || "").trim();

        console.log("\n--------------------------------");
        console.log("Pedido:", pendingOrders.indexOf(doc) + 1);
        console.log("Valor do pedido:", order.total);
        console.log(
            "Criado em:",
            order.createdAt?.toDate?.()?.toISOString() || "(ausente)"
        );

        if (!paymentId) {
            console.log("Resultado: SEM PAYMENT ID");
            continue;
        }

        try {
            const response = await axios.get(
                `https://api.mercadopago.com/v1/payments/${encodeURIComponent(paymentId)}`,
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                    },
                    timeout: 15000,
                }
            );

            const payment = response.data;

            const referenceMatches =
                String(payment.external_reference || "").trim() === doc.id;

            const paymentAmount = Number(payment.transaction_amount);
            const orderAmount = Number(order.total);

            const amountMatches =
                Number.isFinite(paymentAmount) &&
                Number.isFinite(orderAmount) &&
                Math.abs(paymentAmount - orderAmount) <= 0.01;

            const currency = String(
                payment.currency_id || ""
            ).toUpperCase();

            console.log("Status Mercado Pago:", payment.status || "(ausente)");
            console.log(
                "Detalhe do status:",
                payment.status_detail || "(ausente)"
            );
            console.log("Referência corresponde ao pedido:", referenceMatches);
            console.log("Valor no Mercado Pago:", paymentAmount);
            console.log("Valor corresponde:", amountMatches);
            console.log("Moeda:", currency);
            console.log("Moeda BRL:", currency === "BRL");
        } catch (error) {
            console.log("Resultado: ERRO NA CONSULTA");
            console.log(
                "Código HTTP:",
                error.response?.status || "(sem resposta HTTP)"
            );
            console.log(
                "Código do erro:",
                error.code || "(não informado)"
            );
        }
    }

    console.log("\n=== FIM DO DIAGNÓSTICO ===");
}

main().catch((error) => {
    console.error("Diagnóstico interrompido:", error.message);
    process.exitCode = 1;
});
