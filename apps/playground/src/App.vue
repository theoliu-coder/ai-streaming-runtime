<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { ElMessage } from 'element-plus';

import {
  ChatTransportError,
  streamChatEvents,
  type ChatTransportEvent,
} from './streaming/chat-transport.js';

const MAX_PROMPT_LENGTH = 4000;

const prompt = ref('');
const submittedPrompt = ref('');
const reply = ref('');
const errorMessage = ref('');
const isLoading = ref(false);
const completion = ref<Extract<ChatTransportEvent, { event: 'done' }>['data'] | null>(null);

let activeController: AbortController | null = null;
let isUnmounted = false;

// 与后端保持一致，使用去除首尾空白后的长度校验。
const promptLength = computed(() => prompt.value.trim().length);

const inputError = computed(() =>
  promptLength.value > MAX_PROMPT_LENGTH
    ? `The prompt must not exceed ${MAX_PROMPT_LENGTH} characters.`
    : '',
);

const canSend = computed(
  () => !isLoading.value && promptLength.value > 0 && promptLength.value <= MAX_PROMPT_LENGTH,
);

async function handleSend(): Promise<void> {
  if (isUnmounted || activeController || !canSend.value) return;

  const requestPrompt = prompt.value.trim();
  const controller = new AbortController();
  activeController = controller;
  submittedPrompt.value = requestPrompt;
  reply.value = '';
  errorMessage.value = '';
  completion.value = null;
  isLoading.value = true;

  // 停止后可以立即重发，旧请求的事件和清理都不得覆盖新请求。
  const isCurrent = () => !isUnmounted && activeController === controller;

  try {
    for await (const event of streamChatEvents(requestPrompt, { signal: controller.signal })) {
      if (!isCurrent()) return;

      if (event.event === 'delta') {
        reply.value += event.data.text;
      } else {
        completion.value = event.data;
        ElMessage.success('已收到模型回复');
        break;
      }
    }
  } catch (error: unknown) {
    if (!isCurrent()) return;

    if (error instanceof ChatTransportError) {
      if (error.kind === 'cancelled') return;
      errorMessage.value =
        error.kind === 'timeout' || error.code === 'UPSTREAM_TIMEOUT'
          ? 'The request timed out. Please try again later.'
          : error.message;
    } else {
      errorMessage.value = 'The request failed. Please try again later.';
    }
  } finally {
    if (isCurrent()) {
      activeController = null;
      isLoading.value = false;
    }
  }
}

function stopGeneration(): void {
  const controller = activeController;
  // 先解除当前请求的身份，再触发取消。
  activeController = null;
  isLoading.value = false;
  controller?.abort();
}

onBeforeUnmount(() => {
  isUnmounted = true;
  stopGeneration();
});
</script>

<template>
  <main class="playground" :aria-busy="isLoading">
    <el-card shadow="never">
      <template #header>
        <div class="header">
          <h1>AI Streaming Runtime</h1>
          <el-tag type="info">Playground</el-tag>
        </div>
      </template>

      <el-form label-position="top" @submit.prevent="handleSend">
        <el-form-item label="Prompt" :error="inputError">
          <el-input
            v-model="prompt"
            type="textarea"
            :rows="5"
            :disabled="isLoading"
            aria-describedby="prompt-hint"
            placeholder="请输入你的问题..."
          />
        </el-form-item>

        <p id="prompt-hint" class="hint">
          去除首尾空白后 {{ promptLength }} / {{ MAX_PROMPT_LENGTH }} 个字符。
        </p>

        <el-button native-type="submit" type="primary" :loading="isLoading" :disabled="!canSend">
          {{ isLoading ? '生成中...' : '发送' }}
        </el-button>
        <el-button v-if="isLoading" native-type="button" @click="stopGeneration">
          停止生成
        </el-button>
      </el-form>

      <!-- 请求结果变化时，通过礼貌播报通知辅助技术。 -->
      <section class="result" aria-label="请求状态与模型回复" aria-live="polite" aria-atomic="true">
        <p v-if="isLoading" class="hint">正在生成模型回复</p>

        <el-alert
          v-if="errorMessage"
          title="Request failed"
          type="error"
          :closable="false"
          show-icon
        >
          <p class="text-content">{{ errorMessage }}</p>
        </el-alert>
        <template v-if="submittedPrompt">
          <el-divider />

          <h2>本次提交</h2>
          <p class="text-content">{{ submittedPrompt }}</p>
        </template>

        <template v-if="reply">
          <el-divider />

          <h2>模型回复</h2>
          <p class="text-content">{{ reply }}</p>
        </template>

        <p v-if="completion" class="hint">
          模型：{{ completion.model }} · 输入 Token：{{ completion.usage.promptTokens ?? '—' }} ·
          输出 Token：{{ completion.usage.completionTokens ?? '—' }} · 总 Token：{{
            completion.usage.totalTokens ?? '—'
          }}
        </p>
      </section>
    </el-card>
  </main>
</template>

<style scoped>
.playground {
  width: min(100% - 32px, 840px);
  margin: 48px auto;
}

.header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
}

h1 {
  margin: 0;
  font-size: 20px;
}

h2 {
  margin: 0 0 12px;
  font-size: 16px;
}

.hint {
  color: #606266;
  font-size: 13px;
  line-height: 1.6;
}

.result {
  margin-top: 16px;
}

.text-content {
  margin: 0;
  /* 保留多行文本格式，并允许长 URL 等连续内容换行。 */
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.7;
}
</style>
