import {
    auth,
    db,
    messaging
} from './firebase.js';

import {
    getToken,
    onMessage
} from "https://www.gstatic.com/firebasejs/10.12.3/firebase-messaging.js";

import {
    doc,
    setDoc,
    serverTimestamp
} from "https://www.gstatic.com/firebasejs/10.12.3/firebase-firestore.js";


const VAPID_KEY =
    'BIivVHlqw7Z067_8BMT59xjHyIgpbNdGcU-0hwKgbH2GgPbsSYT2BOGpjFisXI7SBT9180oekzagfCZD8ZfYCmw';


let messagingInitialized = false;


/**
 * Inicializa o sistema de notificações
 * para o administrador autenticado.
 */
export async function initializeAdminNotifications() {

    console.log(
        '[NOTIFICATIONS] ===== INÍCIO DA INICIALIZAÇÃO ====='
    );


    if (messagingInitialized) {

        console.log(
            '[NOTIFICATIONS] Já inicializado anteriormente.'
        );

        return true;

    }


    const user =
        auth.currentUser;


    console.log(
        '[NOTIFICATIONS] Usuário autenticado:',
        user
            ? {
                uid: user.uid,
                email: user.email
            }
            : null
    );


    if (!user) {

        console.warn(
            '[NOTIFICATIONS] ERRO: usuário não autenticado.'
        );

        return false;

    }


    if (
        !('Notification' in window)
    ) {

        console.warn(
            '[NOTIFICATIONS] ERRO: API de notificações não disponível.'
        );

        return false;

    }


    if (
        !('serviceWorker' in navigator)
    ) {

        console.warn(
            '[NOTIFICATIONS] ERRO: Service Worker não suportado.'
        );

        return false;

    }


    try {

        /*
         * =====================================================
         * 1. SERVICE WORKER
         * =====================================================
         */

        console.log(
            '[NOTIFICATIONS] 1/4 - Registrando Service Worker...'
        );


        const registration =
            await navigator.serviceWorker.register(
                '/firebase-messaging-sw.js'
            );


        console.log(
            '[NOTIFICATIONS] 1/4 - Service Worker registrado:',
            registration.scope
        );


        /*
         * Esperamos o Service Worker ficar pronto.
         */
        const readyRegistration =
            await navigator.serviceWorker.ready;


        console.log(
            '[NOTIFICATIONS] 1/4 - Service Worker pronto:',
            readyRegistration.scope
        );


        /*
         * =====================================================
         * 2. PERMISSÃO
         * =====================================================
         */

        const permission =
            Notification.permission;


        console.log(
            '[NOTIFICATIONS] 2/4 - Permissão atual:',
            permission
        );


        if (
            permission === 'default'
        ) {

            console.warn(
                '[NOTIFICATIONS] 2/4 - Permissão ainda não solicitada.'
            );

            return false;

        }


        if (
            permission !== 'granted'
        ) {

            console.warn(
                '[NOTIFICATIONS] 2/4 - Permissão negada.'
            );

            return false;

        }


        /*
         * =====================================================
         * 3. TOKEN FCM
         * =====================================================
         */

        console.log(
            '[NOTIFICATIONS] 3/4 - Solicitando token FCM...'
        );


        const token =
            await getToken(
                messaging,
                {
                    vapidKey:
                        VAPID_KEY,

                    serviceWorkerRegistration:
                        readyRegistration
                }
            );


        if (!token) {

            console.error(
                '[NOTIFICATIONS] 3/4 - FALHA: getToken() não retornou token.'
            );

            return false;

        }


        console.log(
            '[NOTIFICATIONS] 3/4 - Token FCM obtido com sucesso.'
        );

        console.log(
            '[NOTIFICATIONS] Token:',
            token
        );


        /*
         * =====================================================
         * 4. FIRESTORE
         * =====================================================
         */

        console.log(
            '[NOTIFICATIONS] 4/4 - Salvando token no Firestore...'
        );


        const tokenRef =
            doc(
                db,
                'notificationTokens',
                token
            );


        await setDoc(
            tokenRef,
            {
                uid:
                    user.uid,

                token,

                platform:
                    'web',

                userAgent:
                    navigator.userAgent,

                updatedAt:
                    serverTimestamp(),

                createdAt:
                    serverTimestamp()
            },
            {
                merge: true
            }
        );


        console.log(
            '[NOTIFICATIONS] 4/4 - Token salvo no Firestore.'
        );


        console.log(
            '[NOTIFICATIONS] ===== NOTIFICAÇÕES ATIVADAS COM SUCESSO ====='
        );


        messagingInitialized =
            true;


        return true;

    } catch (error) {

        console.error(
            '[NOTIFICATIONS] ===== ERRO NA INICIALIZAÇÃO ====='
        );

        console.error(
            '[NOTIFICATIONS] Código:',
            error?.code
        );

        console.error(
            '[NOTIFICATIONS] Mensagem:',
            error?.message
        );

        console.error(
            '[NOTIFICATIONS] Erro completo:',
            error
        );


        return false;

    }

}


/**
 * Solicita autorização para notificações
 * após uma ação explícita do administrador.
 */
export async function requestAdminNotificationPermission() {

    console.log(
        '[NOTIFICATIONS] Solicitação manual de permissão iniciada.'
    );


    if (
        !('Notification' in window)
    ) {

        console.error(
            '[NOTIFICATIONS] API de notificações não disponível.'
        );

        return false;

    }


    try {

        const permission =
            await Notification.requestPermission();


        console.log(
            '[NOTIFICATIONS] Resultado da permissão:',
            permission
        );


        if (
            permission !== 'granted'
        ) {

            console.warn(
                '[NOTIFICATIONS] Permissão não concedida.'
            );

            return false;

        }


        return await initializeAdminNotifications();

    } catch (error) {

        console.error(
            '[NOTIFICATIONS] Erro ao solicitar permissão:'
        );

        console.error(
            '[NOTIFICATIONS] Código:',
            error?.code
        );

        console.error(
            '[NOTIFICATIONS] Mensagem:',
            error?.message
        );

        console.error(
            '[NOTIFICATIONS] Erro completo:',
            error
        );


        return false;

    }

}


/**
 * Escuta mensagens recebidas enquanto
 * o painel está aberto.
 */
export function setupForegroundNotifications() {

    onMessage(
        messaging,
        payload => {

            console.log(
                '[NOTIFICATIONS] Mensagem em foreground:',
                payload
            );


            const notification =
                payload.notification || {};


            const title =
                notification.title ||
                'Olomi';


            const body =
                notification.body ||
                'Você recebeu uma nova notificação.';


            if (
                'Notification' in window &&
                Notification.permission === 'granted'
            ) {

                new Notification(
                    title,
                    {
                        body,

                        icon:
                            notification.icon ||
                            '/favicon.ico',

                        data:
                            payload.data ||
                            {}
                    }
                );

            }

        }
    );

}