// --- Centralized Cart Management ---

const CART_STORAGE_KEY = 'cart';

// Private functions for cart logic
function getCartFromStorage() {
    try {
        return JSON.parse(localStorage.getItem(CART_STORAGE_KEY)) || [];
    } catch (e) {
        console.error("Failed to parse cart from localStorage", e);
        return [];
    }
}

function saveCartToStorage(cart) {
    localStorage.setItem(CART_STORAGE_KEY, JSON.stringify(cart));
}

// Listener for changes
let cartChangeCallback = () => {};

// The single, centralized cart store object
export const cartStore = {
    get: getCartFromStorage,
    set: (cart) => {
        saveCartToStorage(cart);
        cartChangeCallback(cart); // Notify listener on change
    },
    clear: () => {
        localStorage.removeItem(CART_STORAGE_KEY);
        cartChangeCallback([]); // Notify listener
    },
    onChange: (callback) => {
        cartChangeCallback = callback;
    },
    // Helper function to update count on any page
    updateCountUI: () => {
        const cart = getCartFromStorage();
        const cartCountEl = document.getElementById('cart-count');
        if (cartCountEl) {
            cartCountEl.textContent = cart.reduce((count, item) => count + item.qty, 0);
        }
    }
};

// --- Utility Functions ---

/**
 * Formats a number into BRL currency string.
 * @param {number} value - The number to format.
 * @returns {string} - Formatted currency string (e.g., "R$ 12,34").
 */
export function BRL(value) {
    if (typeof value !== 'number') return "R$ 0,00";
    return value.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
}

/**
 * Verifica se o produto possui uma promoção válida.
 * A promoção precisa ser maior que zero e menor que o preço normal.
 */
export function isProductOnPromotion(product = {}) {
    const regularPrice = Number(product.price);
    const promotionalPrice = Number(product.promotionalPrice);

    return (
        Number.isFinite(regularPrice) &&
        regularPrice > 0 &&
        Number.isFinite(promotionalPrice) &&
        promotionalPrice > 0 &&
        promotionalPrice < regularPrice
    );
}

/**
 * Retorna o preço efetivo do produto.
 * Se não houver promoção válida, utiliza o preço normal.
 */
export function getEffectiveProductPrice(product = {}) {
    const regularPrice = Number(product.price);

    if (!Number.isFinite(regularPrice) || regularPrice < 0) {
        return 0;
    }

    if (isProductOnPromotion(product)) {
        return Number(product.promotionalPrice);
    }

    return regularPrice;
}

/**
 * Displays a toast notification using SweetAlert2.
 * Assumes SweetAlert2 library is loaded on the page.
 * @param {string} message - The message to display.
 * @param {string} type - 'success', 'error', 'warning', 'info'.
 */

/**
 * Escapa texto antes de inseri-lo em HTML.
 * @param {unknown} value
 * @returns {string}
 */
export function escapeHTML(value) {
    return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

export function showToast(message, type = 'info') {
    const existingToast = document.querySelector('.olomi-toast');

    if (existingToast) {
        existingToast.remove();
    }

    const toast = document.createElement('div');
    toast.className = `olomi-toast olomi-toast-${type}`;

    toast.innerHTML = `
        <div class="olomi-toast-content">
            <div class="olomi-toast-message">
                ${escapeHTML(String(message))}
            </div>
        </div>

        <button
            type="button"
            class="olomi-toast-close"
            aria-label="Fechar notificação"
        >
            ×
        </button>
    `;

    document.body.appendChild(toast);

    const closeButton = toast.querySelector('.olomi-toast-close');

    const removeToast = () => {
        toast.classList.add('olomi-toast-closing');

        setTimeout(() => {
            toast.remove();
        }, 250);
    };

    closeButton.addEventListener('click', removeToast);

    requestAnimationFrame(() => {
        toast.classList.add('olomi-toast-visible');
    });

    const autoCloseTimer = setTimeout(removeToast, 3500);

    toast.addEventListener('mouseenter', () => {
        clearTimeout(autoCloseTimer);
    });
}


function createToastContainer() {
    const container = document.createElement('div');
    container.id = 'toast-container';
    document.body.appendChild(container);
    return container;
}

/**
 * Shows a confirmation dialog using SweetAlert2.
 * Assumes SweetAlert2 library (sweetalert2.all.min.js) is loaded on the page.
 * @param {string} title - The title of the dialog.
 * @param {string} text - The descriptive text.
 * @returns {Promise<boolean>} - Resolves true if confirmed, false otherwise.
 */
export async function showConfirmation(title, text) {
    // Check if Swal is available
    if (typeof Swal === 'undefined') {
        console.error('SweetAlert2 is not loaded. Please include it in your HTML.');
        // Fallback to native confirm
        return window.confirm(`${title}\n\n${text}`);
    }

    const result = await Swal.fire({
        title: title,
        text: text,
        icon: 'warning',
        showCancelButton: true,
        confirmButtonColor: '#d33',
        cancelButtonColor: '#3085d6',
        confirmButtonText: 'Sim, confirmo!',
        cancelButtonText: 'Cancelar',
    });
    return result.isConfirmed;
}
