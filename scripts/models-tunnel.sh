#!/bin/sh
# Reach the model servers of compose.models.yaml on a GPU server through SSH, as if they
# ran on this machine. For development, and for networks that let SSH through but not
# the model ports. The servers can then stay bound to 127.0.0.1 on the GPU server
# (MODELS_BIND=127.0.0.1) and nothing new is open on its network.
#
#   scripts/models-tunnel.sh <ssh-host> [ssh options…]
#
# then, in .env:
#   VISION_BASE_URL=http://127.0.0.1:8001/v1
#   EMBEDDING_BASE_URL=http://127.0.0.1:8002/v1
#   RERANK_BASE_URL=http://127.0.0.1:8003
#   LLM_BASE_URL=http://127.0.0.1:8004/v1       (when the writer runs there too)
#   LAYOUT_BASE_URL=http://127.0.0.1:8005       (when the layout service runs there too)
#
# Remote ports follow the server's .env (VISION_PORT, EMBEDDING_PORT, RERANK_PORT, LLM_PORT, LAYOUT_PORT);
# say so here when they were moved: REMOTE_RERANK_PORT=8007 scripts/models-tunnel.sh gpu
set -eu
[ $# -ge 1 ] || { echo "usage: $0 <ssh-host> [ssh options…]" >&2; exit 2; }
host=$1; shift
exec ssh -N \
  -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
  -L "127.0.0.1:${LOCAL_VISION_PORT:-8001}:127.0.0.1:${REMOTE_VISION_PORT:-8001}" \
  -L "127.0.0.1:${LOCAL_EMBEDDING_PORT:-8002}:127.0.0.1:${REMOTE_EMBEDDING_PORT:-8002}" \
  -L "127.0.0.1:${LOCAL_RERANK_PORT:-8003}:127.0.0.1:${REMOTE_RERANK_PORT:-8003}" \
  -L "127.0.0.1:${LOCAL_LLM_PORT:-8004}:127.0.0.1:${REMOTE_LLM_PORT:-8004}" \
  -L "127.0.0.1:${LOCAL_LAYOUT_PORT:-8005}:127.0.0.1:${REMOTE_LAYOUT_PORT:-8005}" \
  "$@" "$host"
