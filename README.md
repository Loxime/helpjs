# Helpjs — Hesias Helpdesk

Application de support informatique développée en Node.js 24, Express 5, EJS, Prisma 7, SQLite et Socket.IO.

Helpjs permet d'ouvrir des tickets, de les affecter à des techniciens, de suivre leur résolution et de communiquer en temps réel.

## Fonctionnalités

- Inscription, connexion et déconnexion
- Trois rôles : USER, TECH, ADMIN
- Création, consultation et filtrage des tickets
- Prise en charge et affectation des tickets
- Gestion des statuts et des commentaires
- Historique des changements
- Actualisation en temps réel avec Socket.IO
- Gestion administrative des utilisateurs
- API JSON authentifiée
- Tests automatisés

## Prérequis

- Git
- Docker Engine
- Docker Compose

L'environnement applicatif utilise Node.js 24 dans Docker.

## Installation

Cloner le dépôt :

```bash
git clone https://github.com/Loxime/helpjs.git
cd helpjs
```

Créer la configuration locale :

```bash
cp .env.example .env
```

Dans `.env`, configurer notamment :

```dotenv
PORT=3000
APP_ORIGIN=http://localhost:3000
DATABASE_URL="file:/app/prisma/helpjs.db"
JWT_SECRET=REMPLACER_PAR_UN_SECRET_ALEATOIRE_LONG
```

Générer un secret avec :

```bash
openssl rand -hex 32
```

Remplacer la valeur de `JWT_SECRET` par le résultat. Ne jamais publier le fichier `.env`.

Construire l'environnement et préparer Prisma :

```bash
docker compose build
docker compose run --rm app npx prisma generate
docker compose run --rm app npx prisma migrate deploy
```

Démarrer l'application :

```bash
docker compose up -d
docker compose ps
docker compose logs --tail=50 app
```

Adresse locale : http://localhost:3000

L'adresse utilisée dans le navigateur doit correspondre exactement
à `APP_ORIGIN`, notamment pour le protocole, le nom d'hôte et le port.

Pour arrêter l'application :

```bash
docker compose down
```

Ne pas utiliser `docker compose down -v` sans avoir vérifié les volumes concernés.

## Base de démonstration

Le seed utilise exclusivement une base distincte :

`prisma/helpjs.demo.db`

Préparer les migrations :

```bash
docker compose run --rm \
  -e DATABASE_URL=file:/app/prisma/helpjs.demo.db \
  app npx prisma migrate deploy
```

Initialiser les comptes et tickets :

```bash
docker compose run --rm \
  -e DATABASE_URL=file:/app/prisma/helpjs.demo.db \
  -e DEMO_SEED_CONFIRM=YES \
  -e NODE_ENV=development \
  app npx prisma db seed
```

Le seed est idempotent et refuse les environnements non autorisés. Il ne doit jamais être exécuté en production.

### Comptes de démonstration

| Rôle | Email | Mot de passe |
|---|---|---|
| USER | demo.user@helpjs.invalid | HelpjsUser!2026 |
| TECH | demo.tech@helpjs.invalid | HelpjsTech!2026 |
| ADMIN | demo.admin@helpjs.invalid | HelpjsAdmin!2026 |

Les mots de passe sont réservés à cette base de démonstration. Ils sont hachés avec bcrypt en base de données.

### Démarrer avec les données de démonstration

Arrêter le service applicatif s'il utilise déjà le port 3000 :

```bash
docker compose down
```

Puis lancer le serveur avec la base dédiée :

```bash
docker compose run --rm --service-ports \
  -e DATABASE_URL=file:/app/prisma/helpjs.demo.db \
  -e NODE_ENV=development \
  app node src/server.js
```

Ouvrir http://localhost:3000 et se connecter avec l'un des trois comptes ci-dessus.

## Tests

Après avoir créé le fichier `.env` et renseigné `JWT_SECRET`,
exécuter la suite automatisée :

```bash
make test
```

Le script npm utilise une base SQLite séparée :

`prisma/helpjs.test.db`

Contrôler les dépendances :

```bash
docker compose run --rm app npm audit
```

Vérifier le schéma Prisma :

```bash
docker compose run --rm app npx prisma validate
```

### Rapports qualité

GitHub Actions exécute automatiquement les tests Node.js,
l'audit des dépendances et les contrôles d'accessibilité.

Les rapports sont publiés sur GitHub Pages :

- [Tableau de bord qualité](https://loxime.github.io/helpjs/)
- [Allure Report 3](https://loxime.github.io/helpjs/allure/)
- [Audit axe-core / Playwright](https://loxime.github.io/helpjs/accessibility/)
- [Exécutions GitHub Actions](https://github.com/Loxime/helpjs/actions)

Les audits automatisés d'accessibilité ne constituent pas
une certification de conformité.

## Architecture

```text
src/
  app.js
  server.js
  db.js
  routes/
  services/
  middlewares/
  schemas/
  realtime/
  public/
  views/

prisma/
  migrations/
  schema.prisma
  seed.js

tests/
  integration/
```

La documentation détaillée est disponible dans [DOCUMENTATION.md](DOCUMENTATION.md).

## Sécurité

- Mots de passe hachés avec bcrypt
- Authentification JWT dans un cookie httpOnly
- Vérification des comptes actifs en base
- Autorisations appliquées côté serveur
- Validation des données avec Zod
- Protection contre les requêtes d'origine non autorisée
- Limitation des tentatives de connexion et d'inscription
- Révocation des connexions Socket.IO lors des changements sensibles

Les secrets, bases SQLite et dépendances locales ne doivent pas être inclus dans le rendu.

## Stack

- Node.js 24
- Express 5 et EJS
- Prisma 7.10.1 et SQLite
- Socket.IO 4.8.4
- Zod
- bcrypt
- Docker Compose

## Développement

Les fonctionnalités sont organisées entre routes HTTP, services métier, middlewares, vues EJS et gestionnaires temps réel.

Les évolutions sont testées avant leur intégration. Les migrations Prisma sont versionnées.

Le dépôt comporte une suite de tests exécutée avec le moteur de tests natif de Node.js.
