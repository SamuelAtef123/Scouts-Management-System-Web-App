import webpush from 'web-push';

// Prints a new pair of keys for phone notifications. Make them once, put them in the server's
// environment (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY) and keep them: new keys stop every phone's notifications.
const { publicKey, privateKey } = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`);
