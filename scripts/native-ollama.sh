#!/usr/bin/env sh
# One-time setup for running the models in native Ollama (uses the Mac GPU;
# about 10x faster than Ollama inside Docker). Requires https://ollama.com.
set -e
ollama pull nomic-embed-text
ollama pull qwen2.5:3b
# Bake an 8K context into the chat model (see backend/src/config.ts).
tmp=$(mktemp)
printf 'FROM qwen2.5:3b\nPARAMETER num_ctx 8192\n' > "$tmp"
ollama create qwen2.5-8k -f "$tmp"
rm -f "$tmp"
echo
echo "Done. In .env set: LLM_BASE_URL=http://host.docker.internal:11434/v1"
