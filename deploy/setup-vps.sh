#!/usr/bin/env bash
set -euo pipefail

if [[ "${EUID}" -ne 0 ]]; then
  echo 'Execute este script como root.' >&2
  exit 1
fi

APP_ROOT=/opt/figuraria
PUBLIC_IP=109.111.47.160
REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

apt-get update
apt-get install -y nginx ufw
snap install --classic certbot
ln -sfn /snap/bin/certbot /usr/local/bin/certbot

install -d -m 0755 "$APP_ROOT" /var/www/certbot/.well-known/acme-challenge
install -m 0644 "$REPO_ROOT/deploy/nginx-bootstrap.conf" /etc/nginx/sites-available/figuraria
ln -sfn /etc/nginx/sites-available/figuraria /etc/nginx/sites-enabled/figuraria
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx
systemctl reload nginx

ufw allow OpenSSH
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

certbot certonly --non-interactive --agree-tos --register-unsafely-without-email \
  --webroot --webroot-path /var/www/certbot --preferred-profile shortlived \
  --ip-address "$PUBLIC_IP"

install -m 0644 "$REPO_ROOT/deploy/nginx-figuraria.conf" /etc/nginx/sites-available/figuraria
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
cat > /etc/letsencrypt/renewal-hooks/deploy/10-reload-nginx <<'HOOK'
#!/bin/sh
systemctl reload nginx
HOOK
chmod 0700 /etc/letsencrypt/renewal-hooks/deploy/10-reload-nginx
nginx -t
systemctl reload nginx

echo 'HTTPS do VPS configurado. O aplicativo será ligado somente ao loopback.'
echo 'Crie /opt/figuraria/.env com permissão 0600 antes de iniciar o Compose.'
echo "Inicie com: docker compose -f '$REPO_ROOT/deploy/figuraria-vps.compose.yml' up -d --build"
echo 'Verifique o timer de renovação com: systemctl list-timers | grep certbot'

