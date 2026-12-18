<script setup lang="ts">
import { onMounted } from "vue";

onMounted(() => {
  document.title = "页面不存在 · 加页手记解密手册";
});
</script>

<template>
  <main id="not-found-view" class="view-panel active">
    <section class="parchment-card">
      <div class="card-inner v2-empty">
        <h2>页面不存在</h2>
        <p class="v2-empty-text">地址可能已失效或输入有误。</p>
        <RouterLink to="/" class="tab-btn v2-empty-action">返回选图</RouterLink>
      </div>
    </section>
  </main>
</template>

<style scoped>
#not-found-view { padding: 24px 16px; }
#not-found-view .parchment-card { width: min(560px, 100%); margin: 0 auto; }
.v2-empty-action { display: inline-flex; text-decoration: none; }
.v2-empty h2 { margin: 0 0 8px; font-size: 1.2rem; }
</style>
