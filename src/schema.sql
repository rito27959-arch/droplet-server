-- ============================================================================
-- DROPLET PAY — le schéma.
-- ----------------------------------------------------------------------------
-- Trois règles tiennent tout le reste, et elles sont dans la BASE, pas dans le
-- code : un bug applicatif ne peut pas les contourner.
--
--   1. Partie double. Chaque opération écrit des lignes dont la somme est 0
--      (contrainte différée `ecritures_equilibrees`).
--   2. Pas de découvert. Le solde d'un portefeuille ne descend jamais sous 0
--      (CHECK sur `comptes_registre`, tenu à jour par déclencheur dans la
--      même transaction que l'écriture).
--   3. Rien ne s'efface. Les écritures et le journal refusent UPDATE et DELETE.
--      Une erreur se corrige par une nouvelle opération (nature `correction`).
--
-- Tous les montants sont des ENTIERS (bigint) : des Droplet Credits (DC), ou des francs
-- CFA pour ce qui vient des opérateurs. Aucun nombre à virgule nulle part.
-- ============================================================================

create table if not exists comptes (
  id          text primary key,                 -- le `sub` Droplet ID propre à Pay
  cree_le     timestamptz not null default now()
);

create table if not exists appareils (
  id          text primary key,                 -- identifiant d'appareil Droplet ID
  compte      text not null references comptes(id),
  cle_pub     text not null,                    -- Ed25519 brute, base64url
  cree_le     timestamptz not null default now(),
  revoque_le  timestamptz
);
create index if not exists appareils_compte on appareils (compte);

-- La suppression du compte demandée depuis l'app (voir compte.js).
alter table comptes add column if not exists supprime_le timestamptz;

create table if not exists nonces (
  nonce       text primary key,
  vu_le       timestamptz not null default now()
);

-- ── Le registre ─────────────────────────────────────────────────────────────

create table if not exists comptes_registre (
  id          bigserial primary key,
  code        text unique not null,             -- 'portefeuille:<compte>', 'compensation:mtn', 'produits'
  nature      text not null check (nature in ('portefeuille', 'compensation', 'produits')),
  compte      text references comptes(id),
  solde       bigint not null default 0,
  constraint pas_de_decouvert check (nature <> 'portefeuille' or solde >= 0),
  constraint portefeuille_a_un_titulaire check ((nature = 'portefeuille') = (compte is not null))
);

create table if not exists operations (
  id          uuid primary key,
  nature      text not null check (nature in ('recharge', 'achat', 'cadeau', 'remboursement', 'correction')),
  -- Une opération par fait réel : 'recharge:<id>', 'achat:<compte>:<clé>'.
  -- C'est l'unicité de cette colonne qui empêche de créditer deux fois.
  reference   text unique not null,
  cree_le     timestamptz not null default now(),
  details     jsonb not null default '{}'
);

create table if not exists ecritures (
  id               bigserial primary key,
  operation        uuid not null references operations(id),
  compte_registre  bigint not null references comptes_registre(id),
  montant          bigint not null check (montant <> 0)   -- + crédit, − débit
);
create index if not exists ecritures_operation on ecritures (operation);
create index if not exists ecritures_compte on ecritures (compte_registre, id desc);

create or replace function appliquer_ecriture() returns trigger language plpgsql as $$
begin
  update comptes_registre set solde = solde + new.montant where id = new.compte_registre;
  return new;
end $$;

drop trigger if exists ecriture_appliquee on ecritures;
create trigger ecriture_appliquee after insert on ecritures
  for each row execute function appliquer_ecriture();

create or replace function verifier_equilibre() returns trigger language plpgsql as $$
declare total bigint;
begin
  select coalesce(sum(montant), 0) into total from ecritures where operation = new.operation;
  if total <> 0 then
    raise exception 'operation % desequilibree (somme %)', new.operation, total
      using errcode = 'check_violation';
  end if;
  return null;
end $$;

drop trigger if exists ecritures_equilibrees on ecritures;
create constraint trigger ecritures_equilibrees after insert on ecritures
  deferrable initially deferred
  for each row execute function verifier_equilibre();

create or replace function interdire_modification() returns trigger language plpgsql as $$
begin
  raise exception '% est en ajout seul', tg_table_name using errcode = 'insufficient_privilege';
end $$;

drop trigger if exists ecritures_immuables on ecritures;
create trigger ecritures_immuables before update or delete on ecritures
  for each row execute function interdire_modification();

-- ── Recharges (argent réel → DC) ───────────────────────────────────────

create table if not exists recharges (
  id                uuid primary key,
  compte            text not null references comptes(id),
  palier            text not null,
  montant_xaf       bigint not null check (montant_xaf > 0),
  credits           bigint not null check (credits > 0),
  fournisseur       text not null,
  devise            text not null,             -- ce qui est demandé à l'opérateur (XAF ; EUR en sandbox MTN)
  telephone_masque  text not null,
  ref_fournisseur   text,
  etat              text not null check (etat in ('creee', 'en_attente', 'reussie', 'echouee', 'a_verifier')),
  message           text,
  cree_le           timestamptz not null default now(),
  maj_le            timestamptz not null default now(),
  unique (fournisseur, ref_fournisseur)
);
create index if not exists recharges_attente on recharges (etat, cree_le) where etat in ('creee', 'en_attente', 'a_verifier');
create index if not exists recharges_compte on recharges (compte, cree_le desc);

-- ── Droits (ce qui a été acheté) ────────────────────────────────────────────

-- (user_inventory + subscriptions de la spécification : un droit daté est
-- un abonnement, un droit sans fin est un objet possédé.)
create table if not exists droits (
  id          uuid primary key,
  compte      text not null references comptes(id),   -- qui en profite
  produit     text not null,
  debut       timestamptz not null,
  fin         timestamptz,                            -- null = définitif
  operation   uuid references operations(id),         -- null = article gratuit
  via         text,                                   -- la collection qui l'a apporté, s'il y a lieu
  offert_par  text references comptes(id),
  revoque_le  timestamptz,                            -- remboursé
  cree_le     timestamptz not null default now()
);
create index if not exists droits_compte on droits (compte, produit);
-- Un article définitif n'est possédé qu'une fois (hors droits révoqués) :
-- c'est la base qui empêche le double achat, pas seulement le code.
create unique index if not exists droits_definitif_unique on droits (compte, produit)
  where fin is null and revoque_le is null;

-- ── La boutique : tout ce qui se règle depuis l'administration ──────────────

create table if not exists categories (
  cle       text primary key,
  ordre     int not null default 0
);

create table if not exists collections (
  cle        text primary key,
  ordre      int not null default 0,
  active     boolean not null default true,
  cree_le    timestamptz not null default now()
);

create table if not exists createurs (
  id          text primary key,
  compte      text references comptes(id),
  nom_public  text not null,
  statut      text not null default 'actif' check (statut in ('actif', 'suspendu')),
  cree_le     timestamptz not null default now()
);

-- (store_products + creator_products de la spécification.)
create table if not exists produits (
  cle         text primary key,
  categorie   text not null references categories(cle),
  genre       text not null,            -- cadre, style_nom, badge, theme, stickers, pack, pro, premium, collection
  type        text not null check (type in ('definitif', 'abonnement', 'collection')),
  prix        bigint not null check (prix >= 0),
  jours       int check (jours is null or jours > 0),
  collection  text references collections(cle),
  createur    text references createurs(id),
  statut      text not null default 'publie' check (statut in ('brouillon', 'en_revue', 'publie', 'refuse', 'retire')),
  motif       text,                     -- raison d'un refus de modération
  ordre       int not null default 0,
  nouveau     boolean not null default false,
  mis_en_avant boolean not null default false,
  donnees     jsonb not null default '{}',   -- ce que l'app doit savoir pour l'afficher (couleurs, motif…)
  cree_le     timestamptz not null default now(),
  maj_le      timestamptz not null default now(),
  check ((type = 'abonnement') = (jours is not null))
);

-- Les articles qu'apporte une collection.
create table if not exists collection_articles (
  produit_collection  text not null references produits(cle),
  produit             text not null references produits(cle),
  primary key (produit_collection, produit)
);

-- Pour mesurer l'effet d'un changement de prix : on garde chaque prix et
-- sa date, et les ventes se comparent avant / après.
create table if not exists prix_historique (
  id        bigserial primary key,
  produit   text not null references produits(cle),
  prix      bigint not null,
  depuis    timestamptz not null default now(),
  par       text not null
);

-- (credit_packages.)
create table if not exists paliers (
  cle          text primary key,
  credits      bigint not null check (credits > 0),
  montant_xaf  bigint not null check (montant_xaf > 0),
  actif        boolean not null default true,
  ordre        int not null default 0
);

-- (payment_events.) Chaque réponse d'opérateur relue, telle quelle.
create table if not exists evenements_paiement (
  id         bigserial primary key,
  recharge   uuid not null references recharges(id),
  source     text not null check (source in ('initiation', 'statut', 'rappel')),
  etat       text,
  montant    bigint,
  devise     text,
  message    text,
  quand      timestamptz not null default now()
);
create index if not exists evenements_recharge on evenements_paiement (recharge, id);

-- ── Idempotence ─────────────────────────────────────────────────────────────

create table if not exists idempotence (
  compte      text not null,
  cle         text not null,
  empreinte   text not null,            -- sha256 de méthode + chemin + corps
  statut      int,
  reponse     jsonb,
  cree_le     timestamptz not null default now(),
  primary key (compte, cle)
);

-- ── Journal d'audit, chaîné ─────────────────────────────────────────────────

create table if not exists journal (
  id          bigserial primary key,
  quand       timestamptz not null default now(),
  acteur      text not null,
  action      text not null,
  details     jsonb not null default '{}',
  hash_prec   text not null,
  hash        text not null
);

drop trigger if exists journal_immuable on journal;
create trigger journal_immuable before update or delete on journal
  for each row execute function interdire_modification();

-- Les comptes système, créés une fois.
insert into comptes_registre (code, nature) values ('produits', 'produits') on conflict do nothing;

-- ── Relais SMS : l'encaissement sans API d'opérateur ───────────────────────
-- Le client envoie lui-même l'argent au numéro de réception. Le téléphone
-- relais, qui porte la puce de ce numéro, transmet chaque SMS de l'opérateur ;
-- le serveur le lit, le rapproche d'une recharge ouverte et crédite.

alter table recharges add column if not exists operateur text;
-- Ce que le client doit envoyer EXACTEMENT (palier + éventuel discriminant,
-- quand deux recharges du même montant sont ouvertes en même temps).
alter table recharges add column if not exists montant_a_payer bigint;
-- sha256 du numéro local du payeur : on compare sans garder le numéro en clair.
alter table recharges add column if not exists telephone_empreinte text;
create index if not exists recharges_sms_ouvertes on recharges (fournisseur, montant_a_payer)
  where etat in ('creee', 'en_attente', 'a_verifier');

create table if not exists sms_recus (
  id               bigserial primary key,
  empreinte        text unique not null,         -- sha256(opérateur, expéditeur, corps, reçu_le) : un renvoi n'est compté qu'une fois
  operateur        text not null check (operateur in ('mtn', 'orange')),
  expediteur       text not null,
  corps            text not null,
  recu_le          timestamptz not null,
  recu_serveur_le  timestamptz not null default now(),
  sens             text check (sens in ('credit', 'debit', 'autre')),
  montant          bigint,
  numero_empreinte text,                         -- sha256 du numéro du payeur, s'il figure dans le SMS
  numero_masque    text,
  id_transaction   text,
  solde_apres      bigint,
  etat             text not null check (etat in ('apparie', 'ignore', 'a_revoir', 'rejete')),
  motif            text,
  recharge         uuid references recharges(id),
  traite_par       text
);
create unique index if not exists sms_transaction_unique on sms_recus (operateur, id_transaction) where id_transaction is not null;
create index if not exists sms_a_revoir on sms_recus (etat, recu_le desc);
create index if not exists sms_solde on sms_recus (operateur, recu_le desc) where solde_apres is not null;

-- ── Renouvellement automatique depuis le solde DC ──────────────────────────
-- Choisi par l'utilisateur, abonnement par abonnement. Aucun prélèvement
-- Mobile Money : seuls des DC déjà possédés sont débités.
create table if not exists renouvellements_auto (
  compte      text not null references comptes(id),
  produit     text not null references produits(cle),
  actif       boolean not null default true,
  maj_le      timestamptz not null default now(),
  primary key (compte, produit)
);

create table if not exists renouvellements (
  id          bigserial primary key,
  compte      text not null references comptes(id),
  produit     text not null,
  echeance    timestamptz not null,               -- la fin de la période renouvelée
  etat        text not null check (etat in ('renouvele', 'solde_insuffisant', 'produit_retire')),
  operation   uuid references operations(id),
  quand       timestamptz not null default now(),
  unique (compte, produit, echeance, etat)
);
create index if not exists renouvellements_compte on renouvellements (compte, quand desc);

-- Les téléphones relais appairés. La clé HMAC est créée par le serveur et
-- remise une seule fois, dans le code d'appairage : elle n'apparaît nulle part
-- ailleurs (ni dépôt, ni variable, ni conversation).
create table if not exists relais_appareils (
  id          text primary key,
  cle         text not null,
  nom         text not null default 'relais',
  cree_le     timestamptz not null default now(),
  vu_le       timestamptz,
  revoque_le  timestamptz
);

-- ── Les créateurs : leur part des ventes, et leurs versements ──────────────
-- (voir achats.js › partCreateur et versements.js)
alter table comptes_registre drop constraint if exists comptes_registre_nature_check;
alter table comptes_registre add constraint comptes_registre_nature_check
  check (nature in ('portefeuille', 'compensation', 'produits', 'createur'));
alter table operations drop constraint if exists operations_nature_check;
alter table operations add constraint operations_nature_check
  check (nature in ('recharge', 'achat', 'cadeau', 'remboursement', 'correction', 'versement', 'versement_annule'));

-- Où verser : un numéro MoMo ou Orange Money, réglé depuis l'administration.
alter table createurs add column if not exists canal_versement text check (canal_versement in ('cm.mtn', 'cm.orange'));
alter table createurs add column if not exists telephone_versement text;
alter table createurs add column if not exists destinataire_notchpay text;

create table if not exists versements (
  id            uuid primary key,
  createur      text not null references createurs(id),
  montant       bigint not null check (montant > 0),
  etat          text not null default 'en_cours' check (etat in ('en_cours', 'reussi', 'echoue')),
  ref_notchpay  text,
  operation     uuid references operations(id),
  message       text,
  cree_le       timestamptz not null default now(),
  maj_le        timestamptz not null default now()
);
create index if not exists versements_createur on versements (createur, cree_le desc);
-- Un seul versement en cours par créateur : deux déclenchements simultanés
-- ne versent pas deux fois.
create unique index if not exists versements_un_en_cours on versements (createur) where etat = 'en_cours';


-- ── L'ESPACE CRÉATEUR ─────────────────────────────────────────────────
-- Une personne demande à devenir créatrice depuis l'app ; l'équipe accepte
-- (le créateur est alors créé, lié à son compte) ou refuse avec un motif.
create table if not exists candidatures_createurs (
  compte        text primary key references comptes(id),
  nom_public    text not null,
  presentation  text not null default '',
  statut        text not null default 'en_attente' check (statut in ('en_attente', 'acceptee', 'refusee')),
  motif         text,
  createur      text references createurs(id),
  cree_le       timestamptz not null default now(),
  maj_le        timestamptz not null default now()
);
