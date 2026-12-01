# syntax=docker/dockerfile:1
# Packages a prebuilt SPA, passed in as the `dist` build context. Build it first from
# apps/curator-ui, after the programs, since the app reads their generated IDLs and types:
#   npm ci && npm run build
#   docker build -f apps/curator-ui/Dockerfile --build-context dist=apps/curator-ui/dist -t curator-ui .
#
# Nothing environment-specific is baked into the bundle. The Privy app id comes from
# curator-backend /api/curator/config at runtime (src/app/integrations/privy.ts), and the browser
# reaches curator-backend by a same-origin relative path (the UI and backend share one host: / and
# /api). One image serves every environment. To point the UI at a non-same-origin backend, add a
# runtime config step rather than baking a URL — see apps/curator-ui/README.md.

FROM nginx:1.31-alpine-slim AS runtime
ARG BUILD_VERSION=0.0.0-dev
LABEL org.opencontainers.image.title="curator-ui" \
      org.opencontainers.image.source="https://github.com/corda/corda-protocol-mvp" \
      org.opencontainers.image.version=$BUILD_VERSION
COPY apps/curator-ui/nginx.conf /etc/nginx/nginx.conf
COPY apps/curator-ui/security-headers.conf /etc/nginx/security-headers.conf
COPY --from=dist --chown=nginx:nginx / /usr/share/nginx/html
RUN printf '{"service":"curator-ui","version":"%s"}\n' "$BUILD_VERSION" > /usr/share/nginx/html/version.json
USER nginx
EXPOSE 8080
CMD ["nginx", "-g", "daemon off;"]
