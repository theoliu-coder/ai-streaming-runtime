<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef } from 'vue';

import { createSessionManager } from './session/session-manager.js';
import type { ChatSession, SessionId } from './session/session-types.js';
import { ChatTransportError, streamChatEvents } from './streaming/chat-transport.js';

const MAX_PROMPT_LENGTH = 4000;
const replyStatus = {
  connecting: '正在连接',
  streaming: '生成中',
  completed: '已完成',
  cancelled: '已停止',
  failed: '生成失败',
} as const;

const manager = createSessionManager(streamChatEvents);
const sessionIds = shallowRef<readonly SessionId[]>([]);
const selected = shallowRef<ChatSession | null>(null);
const selectedId = computed(() => selected.value?.id ?? null);
let unsubscribe: (() => void) | undefined;

const prompt = ref('');
const submissionError = ref('');
const promptLength = computed(() => prompt.value.trim().length);
const inputError = computed(() =>
  promptLength.value > MAX_PROMPT_LENGTH
    ? `The prompt must not exceed ${MAX_PROMPT_LENGTH} characters.`
    : '',
);
const isLoading = computed(() => {
  const reply = selected.value?.messages.at(-1);
  return reply?.role === 'assistant' && ['connecting', 'streaming'].includes(reply.status);
});
const canSend = computed(
  () => selected.value !== null && !isLoading.value && promptLength.value > 0 && !inputError.value,
);

function selectSession(id: SessionId | null): void {
  if (id === selectedId.value) return;
  unsubscribe?.();
  const session = id === null ? undefined : manager.getSession(id);
  selected.value = session?.getState() ?? null;
  prompt.value = '';
  submissionError.value = '';
  unsubscribe = session?.subscribe((snapshot) => {
    selected.value = snapshot;
  });
}

function refreshSessions(): void {
  sessionIds.value = manager.getSessions().map((session) => session.getState().id);
}

function newSession(): void {
  const session = manager.createSession();
  refreshSessions();
  selectSession(session.getState().id);
}

function removeSession(id: SessionId): void {
  if (!manager.removeSession(id)) return;
  refreshSessions();
  if (selectedId.value === id) {
    selectSession(sessionIds.value[0] ?? null);
  }
}

async function handleSend(): Promise<void> {
  if (!canSend.value || selectedId.value === null) return;
  const session = manager.getSession(selectedId.value);
  if (!session) return;

  const subscription = unsubscribe;
  const previous = session.getState();
  submissionError.value = '';
  try {
    const sending = session.send(prompt.value);
    if (session.getState() !== previous) prompt.value = '';
    await sending;
  } catch {
    // 发送前的异常只属于发起提交时的选中视图。
    if (unsubscribe === subscription) {
      submissionError.value = 'The message could not be submitted. Please try again.';
    }
  }
}

function stopGeneration(): void {
  if (selectedId.value !== null) manager.getSession(selectedId.value)?.cancel();
}

function errorMessage(error: Error): string {
  if (error instanceof ChatTransportError) {
    if (error.kind === 'timeout' || error.code === 'UPSTREAM_TIMEOUT') {
      return 'The request timed out. Please try again later.';
    }
    if (error.status === 413) {
      return 'The conversation exceeds the request size limit. Start a new session to continue.';
    }
    if (error.code === 'INVALID_REQUEST')
      return 'The conversation does not meet the server input limits. If the history is too large, start a new session.';
    return error.message;
  }
  return 'The request failed. Please try again later.';
}

newSession();

onBeforeUnmount(() => {
  unsubscribe?.();
  unsubscribe = undefined;
  manager.dispose();
});
</script>

<template>
  <main class="playground">
    <el-card shadow="never">
      <template #header>
        <div class="header">
          <h1>AI Streaming Runtime</h1>
          <el-button native-type="button" type="primary" @click="newSession">新建会话</el-button>
        </div>
      </template>

      <div class="chat-layout">
        <nav aria-label="会话列表">
          <ul class="session-list">
            <li v-for="id in sessionIds" :key="id" class="session-row">
              <el-button
                native-type="button"
                :type="id === selectedId ? 'primary' : 'default'"
                :aria-current="id === selectedId ? 'true' : undefined"
                @click="selectSession(id)"
              >
                {{ id }}
              </el-button>
              <el-button
                native-type="button"
                text
                type="danger"
                :aria-label="`删除 ${id}`"
                @click="removeSession(id)"
              >
                删除
              </el-button>
            </li>
          </ul>
        </nav>

        <section v-if="selected" aria-label="当前会话" class="conversation">
          <p v-if="!selected.messages.length" class="hint">发送消息以开始对话。</p>
          <ol v-else class="message-list" aria-label="消息历史">
            <li v-for="message in selected.messages" :key="message.id">
              <article class="message" :class="message.role">
                <h2>{{ message.role === 'user' ? '你' : '助手' }}</h2>
                <p v-if="message.text" class="text-content">{{ message.text }}</p>
                <template v-if="message.role === 'assistant'">
                  <p class="hint" role="status">{{ replyStatus[message.status] }}</p>
                  <p v-if="message.completion" class="hint">
                    模型：{{ message.completion.model }} · 输入 Token：{{
                      message.completion.usage.promptTokens ?? '—'
                    }}
                    · 输出 Token：{{ message.completion.usage.completionTokens ?? '—' }} · 总
                    Token：{{ message.completion.usage.totalTokens ?? '—' }}
                  </p>
                  <el-alert
                    v-if="message.error"
                    :title="errorMessage(message.error)"
                    type="error"
                    :closable="false"
                  />
                </template>
              </article>
            </li>
          </ol>

          <el-form label-position="top" @submit.prevent="handleSend">
            <el-form-item label="Prompt" :error="inputError">
              <el-input
                v-model="prompt"
                type="textarea"
                :rows="4"
                :disabled="isLoading"
                aria-describedby="prompt-hint"
                placeholder="请输入你的问题..."
              />
            </el-form-item>
            <p id="prompt-hint" class="hint">
              去除首尾空白后 {{ promptLength }} / {{ MAX_PROMPT_LENGTH }} 个字符。
            </p>
            <el-alert
              v-if="submissionError"
              :title="submissionError"
              type="error"
              :closable="false"
            />
            <el-button
              native-type="submit"
              type="primary"
              :loading="isLoading"
              :disabled="!canSend"
            >
              {{ isLoading ? '生成中...' : '发送' }}
            </el-button>
            <el-button v-if="isLoading" native-type="button" @click="stopGeneration">
              停止生成
            </el-button>
          </el-form>
        </section>
        <p v-else class="hint">新建会话以开始对话。</p>
      </div>
    </el-card>
  </main>
</template>

<style scoped>
.playground {
  width: min(100% - 32px, 960px);
  margin: 32px auto;
}

.header,
.session-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.header {
  flex-wrap: wrap;
}

h1 {
  margin: 0;
  font-size: 20px;
}

.chat-layout {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 20px;
}

.session-list,
.message-list {
  display: grid;
  gap: 10px;
  padding: 0;
  margin: 0;
  list-style: none;
}

.message-list {
  margin-bottom: 20px;
}

.message {
  padding: 12px;
  border: 1px solid var(--el-border-color-light);
  border-radius: 8px;
}

.message.user {
  background: var(--el-fill-color-light);
}

h2 {
  margin: 0 0 8px;
  font-size: 15px;
}

.hint {
  color: var(--el-text-color-regular);
  font-size: 13px;
  line-height: 1.6;
}

.text-content {
  margin: 0;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  line-height: 1.7;
}

@media (max-width: 640px) {
  .chat-layout {
    grid-template-columns: minmax(0, 1fr);
  }
}
</style>
