#!/bin/bash
# Alias para usar podman-compose en lugar de docker compose
if command -v podman-compose >/dev/null 2>&1; then
  # Convertir docker compose a podman-compose
  if [[ "$1" == "compose" ]]; then
    shift
    exec podman-compose "$@"
  else
    # Para otros comandos de docker, usar podman directamente
    exec podman "$@"
  fi
else
  echo "Error: podman-compose no está instalado"
  exit 1
fi
