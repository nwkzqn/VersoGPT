# VersoGPT 4

Application Node.js/Express avec chat IA, analyse d'images, dictée vocale du navigateur et panneau développeur protégé.

## Lancement
1. `npm install`
2. Copier `.env.example` vers `.env` et renseigner les variables.
3. `npm start`

Sur Render : Build command `npm install`, Start command `npm start`. Ajouter `OPENAI_API_KEY`, `DEV_PASSWORD` et `SESSION_SECRET` dans Environment.

Le micro utilise la reconnaissance vocale du navigateur (HTTPS requis et prise en charge variable selon le navigateur). L'analyse d'image et le chat nécessitent une clé API OpenAI et peuvent entraîner des coûts d'API.

Le lien PayPal fourni ouvre une page externe. Ce projet ne vérifie pas automatiquement les paiements PayPal.me : ne débloquez jamais Premium sur la seule base d'un clic ou d'une valeur stockée dans le navigateur. Vérifiez le paiement côté responsable du compte avant d'accorder l'accès.

Le tableau développeur affiche les sessions actives approximatives de ce processus serveur, pas des utilisateurs uniques authentifiés.
