<!-- doc: privacy -->
# Politique de confidentialité de Posa

Version : 2026-11-22. Concerne Posa 2.84 (Android et ordinateur). Statut : projet, en attente de validation juridique.

Cette politique explique ce que Posa collecte, où cela est stocké, qui le reçoit, combien de temps cela est conservé et comment vous le contrôlez et l'effacez.
**Posa fonctionne en « bring your own key » : l'IA provient du fournisseur que vous choisissez. Posa ne reçoit jamais votre clé et ne conserve pas vos conversations sur ses propres serveurs.**

## 1. Ce que nous collectons

| Information | Où elle est stockée | Quand |
|---|---|---|
| Le texte de vos poses et les réponses de l'IA | **Uniquement en mémoire de l'appareil** ; disparaît à la fermeture de la page | À chaque conversation |
| Les derniers tours de contexte | Mémoire de l'appareil (envoyés avec la requête au modèle) | À chaque conversation |
| Les poses que vous enregistrez (instantané du squelette et miniature) | localStorage de l'appareil (posa.fit.static-poses.v1, 300 max) | À l'enregistrement |
| Mémoire et identité de l'IA | localStorage de l'appareil (posa.memory.v1 200 max / posa.identity.v1) | Quand l'IA retient une préférence |
| Préférences d'interface (langue, niveau de permission, recherche web, modèle, style d'attente, personnage) | localStorage de l'appareil | À la modification des réglages |
| Zoom de la vue | sessionStorage de l'appareil (posa.zoom.stage-scale) | Au zoom |
| Modèles 3D importés | IndexedDB de l'appareil (posa.local-characters) | À l'import d'un GLB |
| Fichiers écrits par l'IA elle-même | IndexedDB de l'appareil (posa-agent-fs) | Quand l'IA utilise un outil fichier |
| Relevés de test (**uniquement si vous activez « enregistrer les données de test »**) | localStorage de l'appareil (posa.test-records.v1, taille plafonnée) et IndexedDB (posa-feedback-v3) | Une fois activé |
| Clé d'API | Ordinateur : ~/.posa/agent-keys.json (AES-256-GCM, clé maître protégée par DPAPI Windows). Android : stockage privé de l'application (clé dans le Keystore système) | À l'enregistrement de la clé |

> **Important** : la clé d'API n'entre ni dans le navigateur, ni dans localStorage, ni dans l'application, et n'est jamais distribuée avec celle-ci.

## 2. Ce qui quitte votre appareil, et qui le reçoit

Votre navigateur **ne parle qu'au proxy local sur 127.0.0.1** ; tous les transferts externes passent par ce service local. Le navigateur ne contacte aucun domaine externe directement.

| Destinataire | Contenu envoyé | Finalité | Quand |
|---|---|---|---|
| Le fournisseur d'IA que vous choisissez dans les réglages (DeepSeek, OpenAI, Anthropic, Gemini, xAI, Qwen, Kimi, minimax, Zhipu GLM, Mistral, Groq, OpenRouter, etc.) | Le texte de vos poses, le contexte récent, les angles articulaires actuels, les candidats de pose, vos poses enregistrées et la mémoire de l'IA | Comprendre votre intention et produire un plan exécutable | Après votre accord, à chaque tour de conversation IA |
| Le même fournisseur (contrôle visuel) | **Captures d'écran du personnage** | Permettre à l'IA de voir avant de juger | Si « autoriser l'analyse des captures du personnage » est activé |
| Le même fournisseur (quand vous joignez une photo) | **La photo que vous avez jointe** | Extraire des informations de pose utiles d'une photo de référence | Quand vous joignez une photo dans le chat |
| DeepSeek (recherche web et récupération de pages) | La requête (128 caractères max) et l'URL à récupérer | Rechercher des pages publiques et en lire une | Recherche en mode « automatique » ou à votre confirmation |
| Endpoints de catalogue de modèles | Uniquement la clé d'API | Découvrir les modèles disponibles | À l'ouverture des réglages ou au changement de fournisseur |
| Fournisseurs (sonde de validité de la clé) | La chaîne fixe « 好 » | Vérifier si la clé est valide ou à court de crédit | À l'enregistrement de la clé ou à l'ouverture des réglages |

**Avant le premier envoi, Posa vous explique séparément le destinataire, le contenu et la finalité, et vous laisse accepter ou refuser. En cas de refus, aucune de ces requêtes n'est envoyée, et la bibliothèque de poses locale, vos poses enregistrées et l'édition de poses restent utilisables.**
Vous pouvez retirer votre accord dans Réglages → Confidentialité. Après retrait, aucune de ces requêtes n'est envoyée.

## 3. Conservation

- **Données sur l'appareil** : conservées jusqu'à votre suppression. Les poses enregistrées sont plafonnées à 300, la mémoire de l'IA à 200, et les relevés de test ont des limites de taille ; **les événements de test dans IndexedDB n'expirent pas automatiquement à ce jour** (à vérifier : ajouter un effacement en un geste et une durée de conservation).
- **Données envoyées aux fournisseurs** : la durée de conservation et l'usage éventuel pour l'entraînement relèvent de **la politique de chaque fournisseur**. Posa ne s'engage sur rien et n'a pas obtenu de confirmation écrite (à vérifier : confirmer avec chaque fournisseur et le indiquer ici).
- **Recherche web** : la requête et l'URL sont envoyées aux services de recherche et de récupération de DeepSeek, avec la même réserve (à vérifier).

## 4. Vos choix

| Ce que vous voulez | Où |
|---|---|
| Ne pas envoyer de captures du personnage | Réglages → Modèles et services → désactiver « autoriser l'analyse des captures du personnage » |
| Couper complètement la recherche web | Réglages → Modèles et services → Recherche web → Désactivée |
| Retirer votre accord | Réglages → Confidentialité → Retirer l'accord |
| Effacer la mémoire de l'IA | Réglages → Confidentialité → Effacer la mémoire de l'IA |
| Effacer toutes les données locales | Réglages → Confidentialité → Effacer toutes les données de l'appareil |
| Supprimer une pose enregistrée | Supprimez-la dans le panneau des poses enregistrées (annulation possible) |
| Supprimer la clé d'API | Réglages → Modèles et services → Effacer la clé |
| Utiliser l'app sans IA | Il suffit de ne pas accepter ; la photothèque, les poses enregistrées, l'édition et l'export PNG fonctionnent hors ligne |

## 5. Mineurs

Le produit s'adresse à un public adulte et nous ne collectons pas sciemment de données personnelles de mineurs.
(À vérifier : seuil d'âge par région, parcours de consentement parental et mode de vérification de l'âge.)

## 6. Modifications et contact

Si cette politique change, la date d'entrée en vigueur est affichée dans l'application, sous Réglages → Confidentialité.
(À vérifier : raison sociale, adresse de contact, contacts par région et désignation d'un responsable de la protection des données.)

<!-- doc: terms -->
# Conditions d'utilisation de Posa

Version : 2026-11-22. Concerne Posa 2.84. Statut : projet, en attente de validation juridique.

## 1. Avertissement important

**Les poses générées ne sont qu'une référence photographique ; ajustez-les selon votre état physique et le contexte de la prise de vue.**

Posa produit des **paramètres de pose corporelle et des suggestions**, pas des conseils médicaux, de rééducation ou d'entraînement.
Jugez et ajustez toujours chaque pose selon votre santé, votre fatigue, l'endroit et la lumière ; arrêtez immédiatement en cas de gêne, de douleur ou de perte d'équilibre, et suivez d'abord l'avis d'un médecin, d'un coach ou du personnel sur place.
Vous assumez les conséquences d'une copie exacte d'une pose suggérée.

## 2. Le service

Posa est un outil de pose IA avec un corps numérique : vous décrivez la pose voulue en langage naturel, l'IA produit des paramètres d'articulation exécutables et l'application affiche un aperçu du personnage sur votre appareil.
La version actuelle comprend une photothèque de poses (500 poses courantes en 10 catégories), l'enregistrement et la restauration de poses, l'édition de poses, l'export PNG, ainsi qu'une recherche web et une analyse de photo de référence en option.

## 3. Votre compte et votre appareil

Posa utilise aujourd'hui l'IA **avec votre propre clé d'API** : vous saisissez la clé d'un fournisseur, le service local la chiffre et la conserve ; elle n'entre ni dans le navigateur ni dans l'application.
Les frais et responsabilités liés à votre clé relèvent de votre accord avec ce fournisseur.
(À vérifier : nécessité d'un compte, existence d'offres payantes, règles pour les comptes de mineurs.)

## 4. Vos contenus et licence

- Le texte que vous saisissez, les photos jointes et les poses enregistrées sont **vos contenus**.
- Vous n'accordez à Posa que ce qui est **nécessaire à la fonction demandée** (par exemple, envoyer votre texte et vos paramètres au fournisseur de modèle choisi pour qu'il produise une suggestion).
- Posa n'utilise pas vos contenus à des fins publicitaires, de profilage ou de vente à des tiers, et ne les transfère pas hors des destinataires listés dans la politique de confidentialité.
- Vous pouvez supprimer des poses enregistrées, vider la mémoire et retirer votre accord à tout moment.

## 5. Disponibilité et évolutions

Posa est fourni « au mieux », sans garantie d'interruption du service ni d'adéquation d'un résultat à une prise de vue particulière.
Les paramètres de pose générés par l'IA peuvent être imprécis et doivent être vérifiés par vous.
Nous pouvons mettre à jour les fonctions, la compatibilité des modèles ou les réglages par défaut ; lorsque la manière de traiter les données change, la politique est mise à jour et la date d'entrée en vigueur est affichée dans l'application.

## 6. Avertissement

Dans les limites permises par la loi, Posa et ses contributeurs ne responds d'aucune perte directe ou indirecte résultant de l'usage du service.
Rien ici ne prive des droits que vous accorde la législation locale de la consommation.

## 7. Droit applicable et contact

(À vérifier : raison sociale, siège, droit applicable et juridiction, résolution des litiges, adresse de contact et mode de notification des changements.)
