# Resend Mailer

Petite interface web pour :
1. importer une liste de contacts (.csv ou .xlsx) dans un **segment** Resend, avec nettoyage automatique (validation + suppression des doublons/emails invalides) ;
2. composer un message (texte + image) et l'envoyer comme **broadcast** à ce segment (immédiatement, programmé, ou en brouillon).

Stack : Node.js + Express + EJS, SDK officiel `resend`. Un seul conteneur, pas de base de données (Resend stocke les contacts/segments/broadcasts pour toi).

## 1. Prérequis côté Resend

1. Crée un compte sur [resend.com](https://resend.com).
2. **Domaines** : ajoute et vérifie le domaine que tu utiliseras comme expéditeur (ex: `tondomaine.com`), en ajoutant les enregistrements DNS (SPF/DKIM) indiqués. Sans ça, l'envoi échouera ou finira en spam.
3. **API Keys** : crée une clé API (`re_xxxx...`), donne-lui au minimum le droit d'envoi (`Full access` le temps de tester).
4. Vérifie dans **Settings → Billing** le nombre de contacts inclus dans ton plan (le plan gratuit a un plafond de contacts pour les Broadcasts/Segments — au-delà il faut passer sur un plan payant basé sur le nombre de contacts).

## 2. Variables d'environnement

Copie `.env.example` en `.env` en local pour tester, et renseigne les mêmes variables dans Dokploy :

| Variable | Description |
|---|---|
| `RESEND_API_KEY` | Clé API Resend |
| `ADMIN_USER` | Identifiant pour se connecter à l'interface |
| `ADMIN_PASSWORD` | Mot de passe — **choisis-en un fort**, l'interface sera exposée sur ton domaine |
| `SESSION_SECRET` | Chaîne aléatoire longue (ex: `openssl rand -hex 32`) |
| `DEFAULT_FROM` | Adresse expéditeur pré-remplie, ex: `Promo <promo@tondomaine.com>` (domaine vérifié) |
| `PORT` | Port interne (3000 par défaut, pas besoin de le changer avec Dokploy) |

## 3. Tester en local avec Docker

```bash
cp .env.example .env
# édite .env avec tes vraies valeurs
docker compose up --build
```

Puis ouvre `http://localhost:3000`, connecte-toi avec `ADMIN_USER` / `ADMIN_PASSWORD`.

## 4. Déployer sur Dokploy

1. Pousse ce dossier dans un repo Git (GitHub/GitLab) — Dokploy build depuis un repo.
2. Dans Dokploy : **Create Application → Docker (Dockerfile)**, connecte le repo.
3. Dans l'onglet **Environment**, ajoute les variables du tableau ci-dessus (`RESEND_API_KEY`, `ADMIN_USER`, `ADMIN_PASSWORD`, `SESSION_SECRET`, `DEFAULT_FROM`).
4. Dans l'onglet **Domains**, ajoute ton domaine/sous-domaine (ex: `mailer.tondomaine.com`) et pointe son DNS (enregistrement A ou CNAME) vers ton serveur Dokploy. Active le certificat SSL automatique (Let's Encrypt) proposé par Dokploy.
5. Dans l'onglet **Advanced → Volumes** (ou équivalent selon version de Dokploy), monte un volume persistant sur `/app/public/uploads` — sinon les images uploadées disparaissent à chaque redéploiement.
6. Vérifie que le port exposé par le conteneur est bien `3000` (c'est ce que le Dockerfile expose).
7. Déploie. Une fois en ligne, va sur `https://mailer.tondomaine.com`, connecte-toi, et teste d'abord l'import avec un petit fichier (5-10 emails) avant d'envoyer à toute ta liste.

## 5. Utilisation

### Importer une liste
- Uploade ton `.csv` ou `.xlsx` (une colonne d'emails, en-tête ou non — peu importe le nom de la colonne).
- Choisis "Nouveau segment" (donne-lui un nom, ex: `Clients Novembre 2026`) ou réutilise un segment existant.
- L'appli valide chaque adresse (format email) et supprime les doublons avant d'envoyer à Resend ; le résultat (combien de valides/invalides/doublons) s'affiche après import.

### Composer et envoyer
- Sélectionne le segment cible, l'expéditeur (doit utiliser ton domaine vérifié), l'objet, une image optionnelle et le texte.
- Choisis **Brouillon** (pour relire d'abord dans le dashboard Resend), **Envoyer maintenant**, ou **Programmer** (date ISO comme `2026-11-27T09:00:00Z`, ou texte naturel comme `in 1 hour`).
- Un lien de désinscription est ajouté automatiquement en bas de chaque email (obligatoire et géré nativement par Resend).

## 6. Limites connues

- L'app ne gère qu'un seul couple identifiant/mot de passe (pas de multi-utilisateurs) — suffisant pour un usage perso/petite équipe.
- Les gros fichiers (plusieurs dizaines de milliers de lignes) peuvent prendre un peu de temps à l'import ; la limite Resend est de 200 Mo par fichier CSV.
- Vérifie toujours le nombre de contacts inclus dans ton plan Resend avant un import massif.
