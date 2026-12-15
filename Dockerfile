FROM node:20-bookworm

WORKDIR /app

# Copiar manifiestos e instalar dependencias de producción
COPY package*.json ./
RUN npm ci --omit=dev

# Instalar Chromium y sus dependencias del sistema para Playwright
RUN npx playwright install --with-deps chromium

# Copiar el resto del proyecto
COPY . .

# Render inyecta PORT automáticamente; por defecto usamos 3000
ENV NODE_ENV=production
EXPOSE 3000

CMD ["npm", "start"]
