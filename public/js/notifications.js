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

    if (messagingInitialized) {
        return true;
    }


    const user =
        auth.currentUser;


    if (!user) {

        console.warn(
            '[NOTIFICATIONS] Usuário não autenticado.'
        );

        return false;

    }


    if (
        !('Notification' in window)
    ) {

        console.warn(
            '[NOTIFICATIONS] Este navegador não suporta notificações.'
        );

        return false;

    }


    if (
        !('serviceWorker' in navigator)
    ) {

        console.warn(
            '[NOTIFICATIONS] Service Worker não suportado.'
        );

        return false;

    }


    try {

        console.log(
            '[NOTIFICATIONS] Registrando Service Worker...'
        );


        const registration =
            await navigator.serviceWorker.register(
                '/firebase-messaging-sw.js'
            );


        console.log(
            '[NOTIFICATIONS] Service Worker registrado:',
            registration.scope
        );


        let permission =
            Notification.permission;


        /*
         * Não pedimos permissão automaticamente.
         *
         * O navegador/iPhone deve receber
         * essa solicitação após uma ação explícita
         * do administrador.
         */
        if (
            permission === 'default'
        ) {

            console.log(
                '[NOTIFICATIONS] Permissão ainda não solicitada.'
            );

            return false;

        }


        if (
            permission !== 'granted'
        ) {

            console.warn(
                '[NOTIFICATIONS] Permissão de notificações negada.'
            );

            return false;

        }


        const token =
            await getToken(
                messaging,
                {
                    vapidKey:
                        VAPID_KEY,

                    serviceWorkerRegistration:
                        registration
                }
            );


        if (!token) {

            console.warn(
                '[NOTIFICATIONS] Não foi possível obter o token FCM.'
            );

            return false;

        }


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
            '[NOTIFICATIONS] Token FCM registrado com sucesso.'
        );


        messagingInitialized =
            true;


        return true;

    } catch (error) {

        console.error(
            '[NOTIFICATIONS] Erro ao inicializar notificações:',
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

    if (
        !('Notification' in window)
    ) {

        return false;

    }


    try {

        const permission =
            await Notification.requestPermission();


        console.log(
            '[NOTIFICATIONS] Permissão:',
            permission
        );


        if (
            permission !== 'granted'
        ) {

            return false;

        }


        return await initializeAdminNotifications();

    } catch (error) {

        console.error(
            '[NOTIFICATIONS] Erro ao solicitar permissão:',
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