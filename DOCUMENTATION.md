# Documentation technique — Helpjs

## 1. Objectif et architecture

Helpjs est une application de gestion de tickets avec interface EJS, API JSON et communication temps réel.

La séparation des responsabilités suit ce parcours :

Navigateur → Express → middlewares → routes → services → Prisma → SQLite

Les routes gèrent le contrat HTTP. Les services portent les règles métier. Prisma assure la persistance.

## 2. Organisation

| Emplacement | Responsabilité |
|---|---|
| `src/app.js` | Configuration Express et montage des routes |
| `src/server.js` | Démarrage HTTP et Socket.IO |
| `src/routes/` | Endpoints JSON et pages |
| `src/services/` | Authentification et opérations métier |
| `src/middlewares/` | Authentification, validation, CSRF et erreurs |
| `src/schemas/` | Schémas Zod pour corps, paramètres et filtres |
| `src/realtime/` | Connexions et notifications Socket.IO |
| `src/views/` | Interfaces EJS |
| `src/public/` | Styles et scripts navigateur |
| `prisma/` | Schéma, migrations et seed |
| `tests/` | Vérifications unitaires et intégration |

Les modèles Prisma sont `User`, `Ticket`, `Comment` et `TicketEvent`.

## 3. Authentification

Les utilisateurs disposent de trois rôles :

- `USER` : création et suivi de ses tickets
- `TECH` : consultation, prise en charge et traitement
- `ADMIN` : droits techniques et administration des comptes

Les mots de passe sont hachés avec bcrypt.

Le JWT est transmis dans un cookie httpOnly. La validation d'un jeton ne suffit pas : l'utilisateur est recherché dans SQLite pour vérifier son existence, son état et son rôle actuel.

Les utilisateurs désactivés ou anonymisés ne peuvent plus s'authentifier.

## 4. Règles métier

Les transitions autorisées sont :

| Statut initial | Statut suivant | Autorisation |
|---|---|---|
| OUVERT | EN_COURS, RESOLU | TECH assigné, ADMIN |
| EN_COURS | OUVERT, RESOLU | TECH assigné, ADMIN |
| RESOLU | OUVERT | Auteur du ticket |
| RESOLU | EN_COURS | TECH assigné, ADMIN |
| RESOLU | FERME | ADMIN |
| FERME | Aucune transition | Aucun rôle |

Le passage à `EN_COURS` ou `RESOLU` nécessite un technicien assigné.

Un technicien ou un administrateur peut prendre un ticket ouvert non assigné. Cette opération affecte le ticket et le passe à `EN_COURS`. Les deux rôles utilisent le même tri métier : non assignés, priorité, date décroissante.

La fermeture d’un ticket résolu est réservée à l’administrateur. Seul l’auteur peut rouvrir un ticket résolu.

Un ticket déjà attribué ne peut pas être repris par un autre technicien sans intervention administrative.

Un ticket fermé n'accepte plus de commentaire ni de changement de statut.

Les règles sont appliquées côté serveur ; masquer un bouton dans EJS ne constitue jamais une autorisation.

## 5. API JSON

### Authentification

- `POST /api/auth/register`
- `POST /api/auth/login`
- `POST /api/auth/logout`

### Tickets

- `GET /api/tickets`
- `POST /api/tickets`
- `GET /api/tickets/:id`
- `PATCH /api/tickets/:id`
- `PATCH /api/tickets/:id/status`
- `PATCH /api/tickets/:id/assignment`
- `GET /api/tickets/:id/comments`
- `POST /api/tickets/:id/comments`
- `GET /api/tickets/:id/history`

Les routes PATCH spécialisées sont conservées pour les interfaces existantes. La route PATCH générale respecte également le contrat de l'examen.

Les erreurs API utilisent des codes HTTP adaptés et un corps JSON.

### Administration

- `GET /api/admin/users`
- `POST /api/admin/users`
- `PATCH /api/admin/users/:id/role`
- `DELETE /api/admin/users/:id`

L'accès est réservé aux administrateurs actifs.

La suppression administrative est logique : le compte est désactivé et anonymisé, tandis que les relations nécessaires à l'historique restent conservées.

## 6. Temps réel

Socket.IO permet :

- La réception des nouveaux tickets par les techniciens et administrateurs
- L'actualisation des statuts
- L'affichage des nouveaux commentaires
- La révocation des connexions après une modification sensible du compte

Les connexions Socket.IO sont authentifiées et les autorisations sont vérifiées côté serveur.

Les salons et leurs événements sont gérés dans `src/realtime/`.

## 7. Persistance et intégrité

Prisma 7 utilise SQLite avec l'adaptateur Better SQLite3.

Les migrations sont versionnées dans `prisma/migrations/`.

Les opérations sensibles sur les tickets utilisent des transactions et des vérifications conditionnelles pour empêcher certaines modifications concurrentes.

L'historique des changements est enregistré avec `TicketEvent`.

### Limites identifiées

La modification des rôles et la suppression de comptes utilisent une transaction unique, de la vérification des droits à la mise à jour conditionnelle. La suppression et le passage au rôle USER exigent l’absence de tickets assignés. La création d’un commentaire vérifie le statut dans la transaction d’écriture. Les scénarios concurrents restent à valider sur SQLite, notamment entre processus indépendants.

L'anonymisation d'un utilisateur ne retire pas automatiquement les éventuelles données personnelles présentes dans le texte libre des tickets et commentaires.

Ces deux questions font partie de la revue de sécurité finale.

## 8. Données de démonstration

Le fichier `prisma/seed.js` initialise trois comptes, quatre tickets et six commentaires.

Il utilise une base distincte nommée `helpjs.demo.db` et nécessite une confirmation explicite.

Le seed est conçu pour être idempotent. Il refuse l'exécution en production et les bases applicatives ou de tests.

Les instructions de lancement figurent dans `README.md`.

## 9. Tests et qualité

La suite utilise `node:test`, `assert`, Supertest, Socket.IO Client et Prisma.

Elle couvre notamment :

- Authentification, cookies et rôles
- Validation des entrées et erreurs HTTP
- Création, affectation et transitions des tickets
- Commentaires, historique et filtres
- Administration et anonymisation
- Connexions Socket.IO et notifications
- Interface EJS
- Idempotence et sécurité du seed

Exécution :

```bash
make test
docker compose run --rm app npm audit
```

La base de tests est distincte de la base de démonstration.

### Intégration continue

Le workflow `.github/workflows/quality.yml` exécute les contrôles
sur les push et pull requests concernant la branche `main`.
Il peut également être déclenché manuellement.

Il utilise :

- Allure Report 3 pour les résultats des tests Node.js.
- npm audit pour les vulnérabilités des dépendances.
- Playwright et axe-core pour les audits d'accessibilité.

Le script `scripts/seed-demo.js` prépare les données nécessaires
aux audits navigateur dans l'environnement isolé de la CI.
Il est distinct du seed de démonstration `prisma/seed.js` et ne doit
pas être exécuté sur une base applicative existante.

Les rapports générés sur `main` sont publiés sur GitHub Pages :
https://loxime.github.io/helpjs/

## 10. Vérifications avant livraison

- Lancer les tests et contrôler les vulnérabilités
- Vérifier les migrations sur une base propre
- Démarrer l'application via Docker
- Tester les trois comptes de démonstration
- Valider manuellement le parcours complet d'un ticket
- Vérifier les échanges temps réel entre deux navigateurs
- Contrôler l'absence de secrets et de bases SQLite dans Git
- Vérifier le README sur une installation neuve

## 11. Décisions techniques

**Express 5** : organisation des routes HTTP et des middlewares.

**EJS** : rendu HTML côté serveur avec JavaScript navigateur ciblé.

**Prisma / SQLite** : persistance simple sans service de base de données supplémentaire.

**JWT / bcrypt** : authentification par jeton et stockage sécurisé des mots de passe.

**Zod** : validation des entrées à la frontière HTTP.

**Socket.IO** : communication bidirectionnelle et notifications sans rechargement.

**Tests natifs Node.js** : vérification automatisée intégrée à l'écosystème Node.
