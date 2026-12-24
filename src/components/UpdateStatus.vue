<script setup lang="ts">
import { updateState as status, RECONCILED_UPSTREAM } from '@/update';
</script>

<template>
  <div class="bbi-update-status" role="status">
    <span v-if="status.checking">Checking English releases and upstream changes…</span>
    <template v-else-if="status.checked">
      <span v-if="!status.latest">English release check unavailable.</span>
      <span v-else-if="status.available">English v{{ status.latest }} available.</span>
      <span v-else>English version is current.</span>
      <span v-if="!status.upstream">Original upstream check unavailable.</span>
      <a v-else-if="status.upstream !== RECONCILED_UPSTREAM"
        :href="'https://github.com/baibai-git/ST-BaiBai-Image/compare/' + RECONCILED_UPSTREAM + '...' + status.upstream"
        target="_blank" rel="noopener noreferrer">Original upstream changed since {{ RECONCILED_UPSTREAM.slice(0,7) }}. Review changes (read-only).</a>
      <span v-else>Original upstream matches {{ RECONCILED_UPSTREAM.slice(0,7) }}.</span>
      <strong v-if="status.warning">{{ status.warning }}</strong>
    </template>
  </div>
</template>
<style scoped>
.bbi-update-status { display: grid; gap: 4px; font-size: 0.9em; overflow-wrap: anywhere; }
.bbi-update-status a { color: inherit; text-decoration: underline; }
</style>
