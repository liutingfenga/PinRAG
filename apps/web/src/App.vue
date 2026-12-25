<script setup lang="ts">
import { computed, shallowRef } from 'vue';
import { useRoute } from 'vue-router';
import { NConfigProvider, NDialogProvider, NMessageProvider, darkTheme } from 'naive-ui';
import WorkbenchShell from './components/WorkbenchShell.vue';

const route = useRoute();
const darkMode = shallowRef(false);
const isStandalone = computed(() => Boolean(route.meta.public || route.meta.standalone));

const themeOverrides = {
  common: {
    primaryColor: '#3769f5',
    primaryColorHover: '#4b7bff',
    primaryColorPressed: '#2854dc',
    borderRadius: '10px',
    fontFamily: 'Inter, "SF Pro Display", "PingFang SC", "Microsoft YaHei", sans-serif',
  },
};
</script>

<template>
  <NConfigProvider :theme="darkMode ? darkTheme : null" :theme-overrides="themeOverrides" abstract>
    <NMessageProvider>
      <NDialogProvider>
        <RouterView v-if="isStandalone" />
        <WorkbenchShell v-else v-model:dark-mode="darkMode" />
      </NDialogProvider>
    </NMessageProvider>
  </NConfigProvider>
</template>
