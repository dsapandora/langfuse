#!/bin/bash
# Wrapper para usar podman-compose en lugar de docker compose
# Uso: ./docker-compose.sh compose -f docker-compose.dev.yml up -d
if [[ "$1" == "compose" ]]; then
  shift
  exec podman-compose "$@"
else
  exec podman "$@"
fi
