/**
 * Skapar nycklarna för pushnotiser (VAPID). Kör en gång och lägg värdena i .env.
 * Den privata nyckeln är hemlig. Byter du nycklar måste alla slå på notiser igen.
 */
import webpush from 'web-push';

const k = webpush.generateVAPIDKeys();
console.log(`VAPID_PUBLIC_KEY=${k.publicKey}`);
console.log(`VAPID_PRIVATE_KEY=${k.privateKey}`);
