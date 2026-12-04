const {
    initializeApp,
    applicationDefault,
} = require("firebase-admin/app");

const {
    getFirestore,
} = require("firebase-admin/firestore");

initializeApp({
    credential: applicationDefault(),
    projectId: "olomi-428be",
});

async function main() {
    const db = getFirestore();
    const snapshot = await db.collection("orders").get();

    const summary = {
        total: snapshot.size,
        byOrderStatus: {},
        byReservationStatus: {},
        withNextAttemptAt: 0,
        withoutNextAttemptAt: 0,
        withExpiresAt: 0,
        withoutExpiresAt: 0,
        activeAndPending: 0,
    };

    for (const doc of snapshot.docs) {
        const order = doc.data();

        const status = order.status || "(ausente)";
        const reservationStatus =
            order.reservation?.status || "(ausente)";

        summary.byOrderStatus[status] =
            (summary.byOrderStatus[status] || 0) + 1;

        summary.byReservationStatus[reservationStatus] =
            (summary.byReservationStatus[reservationStatus] || 0) + 1;

        if (order.reconciliation?.nextAttemptAt != null) {
            summary.withNextAttemptAt++;
        } else {
            summary.withoutNextAttemptAt++;
        }

        if (order.reservation?.expiresAt?.toMillis) {
            summary.withExpiresAt++;
        } else {
            summary.withoutExpiresAt++;
        }

        if (
            order.status === "pending" &&
            order.reservation?.status === "active"
        ) {
            summary.activeAndPending++;
        }
    }

    console.log("\n=== DIAGNÓSTICO DA COLEÇÃO ORDERS ===");
    console.dir(summary, { depth: null });
}

main().catch((error) => {
    console.error("Erro no diagnóstico:", error);
    process.exitCode = 1;
});
