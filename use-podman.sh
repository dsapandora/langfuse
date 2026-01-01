#!/bin/bash
# Script helper para usar podman-compose con Langfuse
# Uso: source ./use-podman.sh  (para activar en la sesión actual)

# Crear función docker que redirige a podman-compose
docker() {
  if [[ "$1" == "compose" ]]; then
    shift
    podman-compose "$@"
  else
    podman "$@"
  fi
}

export -f docker
echo "✅ Alias 'docker' configurado para usar podman/podman-compose"
echo "   Ahora puedes ejecutar: pnpm run infra:dev:up"
