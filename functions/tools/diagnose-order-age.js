const {
    initializeApp,
    applicationDefault,
} = require("firebase-admin/app");

const { getFirestore } = require("firebase-admin/firestore");

initializeApp({
    credential: applicationDefault(),
    projectId: "olomi-428be",
});

async function main() {
    const db = getFirestore();
    const snapshot = await db.collection("orders").get();

    const now = Date.now();

    console.log("\n=== IDADE DOS PEDIDOS ===");

    for (const doc of snapshot.docs) {
        const order = doc.data();
        const createdAt = order.createdAt?.toDate?.();

        console.log("\nPedido:");
        console.log("Status:", order.status || "(ausente)");
        console.log(
            "Criado em:",
            createdAt ? createdAt.toISOString() : "(data ausente)"
        );

        if (createdAt) {
            const ageHours = (now - createdAt.getTime()) / 3600000;
            console.log("Idade em horas:", ageHours.toFixed(1));
        }

        console.log("Possui paymentId:", Boolean(order.paymentId));
    }
}

main().catch((error) => {
    console.error("Erro:", error);
    process.exitCode = 1;
});
