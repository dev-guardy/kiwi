#!/bin/sh
# Is there room on the GPU server for the models this product runs locally?
# Read-only: prints disk, memory and GPU use and compares them with what the model
# stack in compose.models.yaml needs. Run it on the server, or from elsewhere:
#
#   ssh <gpu-server> 'sh -s' < scripts/check-model-host.sh
#
# Needs (defaults of compose.models.yaml):
#   disk  ~56 GB  vision model weights ~18 GB, embeddings ~2.3 GB, reranker ~2.3 GB, container images ~30 GB
#                 (the layout service's ~11 GB of them, its models inside)
#   VRAM  ~31 GB  vision ~22 GB (8B model in 16-bit with its cache), embeddings ~2 GB, reranker ~2 GB, layout ~3 GB
set -u
NEED_DISK_GB=${NEED_DISK_GB:-56}
NEED_VRAM_MB=${NEED_VRAM_MB:-31000}
MODEL_DIR=${MODEL_DIR:-$HOME/.cache/huggingface}

echo "== host"; hostname; uptime | sed 's/^ *//'
echo; echo "== disk"; df -h -x tmpfs -x devtmpfs -x overlay -x squashfs 2>/dev/null || df -h
dir=$MODEL_DIR; while [ ! -d "$dir" ] && [ "$dir" != "/" ]; do dir=$(dirname "$dir"); done
free_gb=$(df -Pk "$dir" | awk 'NR==2 {printf "%d", $4/1024/1024}')
echo; echo "model directory $MODEL_DIR (on $dir): ${free_gb} GB free, ${NEED_DISK_GB} GB needed"
docker_root=$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || true)
if [ -n "$docker_root" ]; then
  d_free=$(df -Pk "$docker_root" | awk 'NR==2 {printf "%d", $4/1024/1024}')
  echo "docker data $docker_root: ${d_free} GB free"
  docker system df 2>/dev/null | sed 's/^/  /'
fi
echo; echo "== what is taking space (largest first)"
du -sh "$HOME/.cache/huggingface" /root/.ollama /usr/share/ollama /data /models /opt/models 2>/dev/null | sort -rh | head -8
echo; echo "== memory"; free -g 2>/dev/null | head -2
echo; echo "== gpu"
if command -v nvidia-smi >/dev/null 2>&1; then
  nvidia-smi --query-gpu=index,name,memory.used,memory.total,utilization.gpu --format=csv,noheader
  echo "-- processes on the gpu"
  nvidia-smi --query-compute-apps=pid,used_memory,process_name --format=csv,noheader | cut -c1-140
  free_mb=$(nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits | sort -rn | head -1)
else
  echo "nvidia-smi not found"; free_mb=0
fi
echo; echo "== verdict"
ok=1
if [ "${free_gb:-0}" -lt "$NEED_DISK_GB" ]; then echo "DISK  short: ${free_gb} GB free, ${NEED_DISK_GB} GB needed (move MODEL_DIR to a larger disk or clear old model caches)"; ok=0; else echo "DISK  ok: ${free_gb} GB free"; fi
if [ "${free_mb:-0}" -lt "$NEED_VRAM_MB" ]; then echo "VRAM  short: ${free_mb} MiB free on the emptiest GPU, ${NEED_VRAM_MB} MiB needed (stop what holds the GPU, or lower VISION_GPU_FRACTION / serve a quantized build)"; ok=0; else echo "VRAM  ok: ${free_mb} MiB free on the emptiest GPU"; fi
[ "$ok" = 1 ] && echo "The model stack fits." || echo "The model stack does not fit as it is."
