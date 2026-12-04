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

function describeFields(data, prefix = "", depth = 0) {
    if (!data || typeof data !== "object" || depth > 2) {
        return [];
    }

    const result = [];

    for (const [key, value] of Object.entries(data)) {
        if (
            ["customer", "items", "address", "email",
             "phone", "payer", "payment", "shippingAddress"].includes(key)
        ) {
            result.push(`${prefix}${key}: [omitido]`);
            continue;
        }

        const path = `${prefix}${key}`;

        if (
            value &&
            typeof value === "object" &&
            typeof value.toMillis !== "function" &&
            !Array.isArray(value)
        ) {
            result.push(`${path}: objeto`);
            result.push(...describeFields(value, `${path}.`, depth + 1));
        } else if (value === null) {
            result.push(`${path}: null`);
        } else if (typeof value?.toMillis === "function") {
            result.push(`${path}: Timestamp`);
        } else if (Array.isArray(value)) {
            result.push(`${path}: array`);
        } else {
            result.push(`${path}: ${typeof value}`);
        }
    }

    return result;
}

async function main() {
    const db = getFirestore();
    const snapshot = await db.collection("orders").get();

    console.log("\n=== ESTRUTURA DOS PEDIDOS ===");

    let index = 0;

    for (const document of snapshot.docs) {
        index++;

        const order = document.data();

        console.log(`\n--- PEDIDO ${index} ---`);
        console.log("status:", order.status || "(ausente)");
        console.log("paymentStatus:", order.paymentStatus || "(ausente)");
        console.log("Possui paymentId:", Boolean(order.paymentId));

        console.log("\nCampos e tipos:");
        console.log(describeFields(order).join("\n"));
    }
}

main().catch((error) => {
    console.error("Erro no diagnóstico:", error);
    process.exitCode = 1;
});
