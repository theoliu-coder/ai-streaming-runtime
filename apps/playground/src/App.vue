<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';
import { ElMessage } from 'element-plus';

import { createRuntime } from './runtime/runtime.js';
import { ChatTransportError, streamChatEvents } from './streaming/chat-transport.js';

const MAX_PROMPT_LENGTH = 4000;

const prompt = ref('');
const submittedPrompt = ref('');
const runtime = createRuntime(streamChatEvents);
const state = shallowRef(runtime.getState());

const isLoading = computed(
  () => state.value.status === 'connecting' || state.value.status === 'streaming',
);
const reply = computed(() => state.value.text);
const completion = computed(() => state.value.completion);
const errorMessage = computed(() => {
  const error = state.value.error;
  if (!error) return '';

  if (error instanceof ChatTransportError) {
    if (error.kind === 'cancelled') return '';
    if (error.kind === 'timeout' || error.code === 'UPSTREAM_TIMEOUT') {
      return 'The request timed out. Please try again later.';
    }
    return error.message;
  }

  return 'The request failed. Please try again later.';
});

runtime.subscribe((next) => {
  state.value = next;
  if (next.status === 'completed') ElMessage.success('已收到模型回复');
});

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

function handleSend(): void {
  if (!canSend.value) return;

  const requestPrompt = prompt.value.trim();
  submittedPrompt.value = requestPrompt;
  void runtime.start([{ role: 'user', content: requestPrompt }]);
}

onBeforeUnmount(() => {
  runtime.dispose();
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
        <el-button v-if="isLoading" native-type="button" @click="runtime.cancel()">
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
