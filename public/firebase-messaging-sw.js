importScripts(
    'https://www.gstatic.com/firebasejs/10.12.3/firebase-app-compat.js'
);

importScripts(
    'https://www.gstatic.com/firebasejs/10.12.3/firebase-messaging-compat.js'
);


firebase.initializeApp({
    apiKey: "AIzaSyBF12hSZxCHFCp8PYq_p8kEvtZS_JbhC0k",
    authDomain: "olomi-428be.firebaseapp.com",
    projectId: "olomi-428be",
    storageBucket: "olomi-428be.firebasestorage.app",
    messagingSenderId: "914110620241",
    appId: "1:914110620241:web:9fcedc4651822e8a94ce70",
    measurementId: "G-TB11JRLDNK"
});


const messaging =
    firebase.messaging();


messaging.onBackgroundMessage(
    payload => {

        console.log(
            '[FCM] Notificação recebida em background:',
            payload
        );


        const notification =
            payload.notification || {};


        const title =
            notification.title ||
            'Olomi';


        const options = {

            body:
                notification.body ||
                'Você recebeu uma nova notificação.',

            icon:
                notification.icon ||
                '/favicon.ico',

            data:
                payload.data || {}

        };


        self.registration.showNotification(
            title,
            options
        );

    }
);


self.addEventListener(
    'notificationclick',
    event => {

        event.notification.close();


        const orderId =
            event.notification?.data?.orderId;


        let targetUrl =
            '/admin.html';


        if (orderId) {

            targetUrl =
                `/admin.html?orderId=${encodeURIComponent(
                    orderId
                )}`;

        }


        event.waitUntil(

            clients.matchAll({
                type: 'window',
                includeUncontrolled: true
            })

                .then(
                    clientList => {

                        for (
                            const client of clientList
                        ) {

                            if (
                                'focus' in client
                            ) {

                                client.navigate(
                                    targetUrl
                                );

                                return client.focus();

                            }

                        }


                        if (
                            clients.openWindow
                        ) {

                            return clients.openWindow(
                                targetUrl
                            );

                        }

                    }
                )

        );

    }
);