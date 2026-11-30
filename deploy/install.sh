#!/usr/bin/env bash
# ==============================================================================
# ARCHITECT AI - Script de Instalación y Despliegue Automatizado para VPS
# Probado en Ubuntu 22.04 LTS / 24.04 LTS (Hostinger, Hetzner, DigitalOcean)
# ==============================================================================

set -e

GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

echo -e "${BLUE}=====================================================${NC}"
echo -e "${GREEN}      ARCHITECT AI - Instalador de Servidor VPS      ${NC}"
echo -e "${BLUE}=====================================================${NC}"

if [ "$EUID" -ne 0 ]; then
  echo -e "${RED}[ERROR] Por favor ejecuta este script con permisos root o sudo: sudo bash deploy/install.sh${NC}"
  exit 1
fi

echo -e "\n${YELLOW}[1/6] Actualizando paquetes del sistema...${NC}"
apt-get update -y
apt-get install -y curl wget git ufw nginx certbot python3-certbot-nginx

# Instalar Docker si no existe
if ! command -v docker &> /dev/null; then
    echo -e "\n${YELLOW}[2/6] Instalando Docker y Docker Compose...${NC}"
    curl -fsSL https://get.docker.com -o get-docker.sh
    sh get-docker.sh
    rm -f get-docker.sh
    systemctl enable docker
    systemctl start docker
else
    echo -e "\n${GREEN}[2/6] Docker ya se encuentra instalado.${NC}"
fi

# Verificar plugin de compose
if ! docker compose version &> /dev/null; then
    echo -e "${YELLOW}Instalando docker-compose-plugin...${NC}"
    apt-get install -y docker-compose-plugin
fi

echo -e "\n${YELLOW}[3/6] Verificando variables de entorno (.env)...${NC}"
if [ ! -f .env ]; then
    if [ -f .env.example ]; then
        cp .env.example .env
        echo -e "${GREEN}Archivo .env creado a partir de .env.example.${NC}"
        echo -e "${YELLOW}IMPORTANTE: Recuerda editar .env con tu GEMINI_API_KEY y credenciales.${NC}"
    fi
fi

echo -e "\n${YELLOW}[4/6] Configurando Nginx Reverse Proxy (Puerto 80)...${NC}"
cp deploy/nginx.conf /etc/nginx/sites-available/architect.conf
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/architect.conf /etc/nginx/sites-enabled/architect.conf
nginx -t
systemctl restart nginx

echo -e "\n${YELLOW}[5/6] Construyendo y levantando contenedores con Docker Compose...${NC}"
docker compose down || true
docker compose up -d --build

echo -e "\n${YELLOW}[6/6] Esperando arranque de la base de datos y backend...${NC}"
sleep 10

IP_PUBLICA=$(curl -s -4 ifconfig.me || hostname -I | awk '{print $1}')

echo -e "\n${GREEN}=====================================================${NC}"
echo -e "${GREEN}   ¡DESPLIEGUE COMPLETADO EXITOSAMENTE! 🚀           ${NC}"
echo -e "${GREEN}=====================================================${NC}"
echo -e "Ya puedes entrar a tu página web desde cualquier navegador en:"
echo -e "${BLUE}http://${IP_PUBLICA}${NC}"
echo -e "\nSi compraste un dominio (ej. midominio.com), apunta sus DNS (registro A) a la IP: ${IP_PUBLICA}"
echo -e "Y luego activa el candado SSL (HTTPS) gratis ejecutando:"
echo -e "${YELLOW}sudo certbot --nginx -d midominio.com -d www.midominio.com${NC}"
echo -e "${BLUE}=====================================================${NC}\n"
