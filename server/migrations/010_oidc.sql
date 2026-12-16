-- Single sign-on through an OpenID Connect provider.
--
-- A person who signs in through the provider is the same local user every time: the
-- provider's subject is remembered on the user. Groups that came from the provider are
-- marked, so that syncing a person's memberships at sign-in only ever touches those and
-- never a group an administrator made by hand.

alter table users add column if not exists oidc_issuer text;
alter table users add column if not exists oidc_sub text;
create unique index if not exists users_oidc_subject on users (oidc_issuer, oidc_sub) where oidc_sub is not null;

-- 'local': made in the administrator console. 'oidc': made from a provider's groups claim.
alter table groups add column if not exists origin text not null default 'local';

-- A sign-in that has been sent to the provider and has not come back yet. The key is a
-- hash of the state value, which the browser also holds in a cookie; nonce and PKCE
-- verifier never leave the server.
create table if not exists oidc_logins (
  id            text primary key,
  nonce         text not null,
  verifier      text not null,
  redirect_url  text not null,
  next          text not null,
  expires_at    timestamptz not null
);
create index if not exists oidc_logins_expiry on oidc_logins (expires_at);
