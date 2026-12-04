const {
    initializeApp,
    applicationDefault,
} = require("firebase-admin/app");

const {
    getFirestore,
    FieldPath,
} = require("firebase-admin/firestore");

// Projeto fixado intencionalmente para evitar alterações no Okan.
const PROJECT_ID = "olomi-428be";
const PAGE_SIZE = 200;
const APPLY_CHANGES = process.argv.includes("--apply");

initializeApp({
    credential: applicationDefault(),
    projectId: PROJECT_ID,
});

const db = getFirestore();

function isEligible(order) {
    return (
        order.reservation?.status === "active" &&
        order.status === "pending" &&
        order.reconciliation?.nextAttemptAt == null &&
        typeof order.reservation?.expiresAt?.toMillis === "function"
    );
}

async function migrateOrder(orderRef) {
    return db.runTransaction(async (transaction) => {
        const snapshot = await transaction.get(orderRef);

        if (!snapshot.exists) {
            return "not_found";
        }

        const order = snapshot.data();

        // Revalida tudo dentro da transação para evitar
        // modificar pedidos que mudaram durante a migração.
        if (
            order.reservation?.status !== "active" ||
            order.status !== "pending" ||
            order.reconciliation?.nextAttemptAt != null ||
            typeof order.reservation?.expiresAt?.toMillis !== "function"
        ) {
            return "changed";
        }

        transaction.update(orderRef, {
            "reconciliation.nextAttemptAt":
                order.reservation.expiresAt,
        });

        return "updated";
    });
}

async function main() {
    console.log("========================================");
    console.log("MIGRAÇÃO DA FILA DE RECONCILIAÇÃO");
    console.log("========================================");
    console.log("Projeto:", PROJECT_ID);
    console.log(
        "Modo:",
        APPLY_CHANGES ? "APLICAÇÃO REAL" : "SIMULAÇÃO"
    );

    const counters = {
        scanned: 0,
        eligible: 0,
        alreadyScheduled: 0,
        inactiveOrNotPending: 0,
        missingExpiration: 0,
        updated: 0,
        changedDuringMigration: 0,
        notFound: 0,
    };

    const samples = [];
    let lastDocument = null;

    while (true) {
        let query = db
            .collection("orders")
            .orderBy(FieldPath.documentId())
            .limit(PAGE_SIZE);

        if (lastDocument) {
            query = query.startAfter(lastDocument);
        }

        const snapshot = await query.get();

        if (snapshot.empty) {
            break;
        }

        for (const document of snapshot.docs) {
            counters.scanned++;

            const order = document.data();

            if (
                order.reservation?.status !== "active" ||
                order.status !== "pending"
            ) {
                counters.inactiveOrNotPending++;
                continue;
            }

            if (
                order.reconciliation?.nextAttemptAt != null
            ) {
                counters.alreadyScheduled++;
                continue;
            }

            const expiresAt = order.reservation?.expiresAt;

            if (typeof expiresAt?.toMillis !== "function") {
                counters.missingExpiration++;
                continue;
            }

            counters.eligible++;

            if (samples.length < 20) {
                samples.push({
                    id: document.id,
                    expiresAt: expiresAt.toDate().toISOString(),
                });
            }

            if (APPLY_CHANGES) {
                const result = await migrateOrder(document.ref);

                if (result === "updated") {
                    counters.updated++;
                } else if (result === "changed") {
                    counters.changedDuringMigration++;
                } else if (result === "not_found") {
                    counters.notFound++;
                }
            }
        }

        lastDocument = snapshot.docs[snapshot.docs.length - 1];

        console.log(
            `Documentos analisados: ${counters.scanned}`
        );
    }

    console.log("\n========== RESULTADO ==========");

    console.table(counters);

    if (samples.length > 0) {
        console.log("\nExemplos de pedidos elegíveis:");
        console.table(samples);
    }

    if (!APPLY_CHANGES) {
        console.log("\nSIMULAÇÃO CONCLUÍDA.");
        console.log("Nenhum documento foi alterado.");
        console.log(
            "Para aplicar, execute novamente com --apply."
        );
    } else {
        console.log("\nMIGRAÇÃO CONCLUÍDA.");
        console.log(
            `Pedidos efetivamente atualizados: ${counters.updated}`
        );
    }
}

main().catch((error) => {
    console.error("\nERRO NA MIGRAÇÃO:");
    console.error(error);
    process.exitCode = 1;
});
