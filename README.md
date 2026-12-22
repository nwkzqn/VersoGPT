# VersoGPT v2 — version corrigée

## Fonctions
- Chat via l'API Responses d'OpenAI.
- Envoi d'images au chat (PNG/JPG/WEBP, limite 4 Mo).
- Génération d'images via `gpt-image-1` (si activé sur le compte API).
- Dictée vocale avec Web Speech API (navigateur compatible, généralement HTTPS).
- Console développeur protégée par `DEV_PASSWORD` et cookie HTTP-only.
- Commandes personnalisées persistées dans `commands.json`, gérées depuis la console.
- Compteur d'utilisateurs actifs approximatif (visiteurs uniques par onglet/navigateur, activité 60 secondes).
- Paiement PayPal conservé en mode sandbox par défaut.

## Installation
1. Node.js 20+.
2. `npm install`
3. Copier `.env.example` vers `.env`, puis remplir `OPENAI_API_KEY`, `SESSION_SECRET` et `DEV_PASSWORD`.
4. `npm start`, puis ouvrir `http://localhost:3000`.

## Commandes personnalisées
Dans la console DEV, crée une commande avec son nom, sa description et sa réponse.
Les visiteurs l'utilisent ensuite dans le chat avec `/nom`. Dans la réponse, `{texte}` est remplacé par le texte écrit après la commande.
La commande `/createcommande nom | description | réponse` est aussi reconnue comme demande d'aide/format, mais la création réelle doit être faite dans la console développeur pour éviter que n'importe quel visiteur ajoute des commandes.

## Important
- Le compteur indique les visiteurs ayant envoyé un signal récemment, pas des comptes authentifiés ni des personnes uniques garanties.
- Le mode développeur ne permet pas d'exécuter du code arbitraire : il gère uniquement des commandes-réponses.
- Le micro nécessite un navigateur compatible et souvent HTTPS. Le navigateur doit autoriser l'accès au micro.
- L'API OpenAI nécessite une clé valide, des crédits et l'accès aux modèles utilisés. Les clés restent côté serveur.
- Les paiements doivent être administrés et vérifiés par un adulte responsable. PayPal Sandbox ne prélève pas d'argent réel. Ne passe pas en production sans configuration et vérifications appropriées.
