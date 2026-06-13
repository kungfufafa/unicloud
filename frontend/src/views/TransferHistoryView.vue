<script setup>
import { computed, onBeforeUnmount, onMounted } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import {
	IconArrowRight,
	IconCircleCheck,
	IconClockHour4,
	IconLoader2,
	IconRefresh,
	IconRotateClockwise,
	IconX,
} from '@tabler/icons-vue';
import DriveShell from '../components/DriveShell.vue';
import { useCloudTransfersStore } from '../stores/cloudTransfers';

const { t } = useI18n();
const transferStore = useCloudTransfersStore();
const { transfers, isLoading, error } = storeToRefs(transferStore);

const activeStatuses = new Set(['pending', 'queued', 'transferring']);
const retryableStatuses = new Set(['failed', 'partially_completed']);
const cancellableStatuses = new Set(['pending', 'queued', 'transferring']);

const sortedTransfers = computed(() => [...transfers.value].sort((left, right) => {
	return new Date(right.created_at || 0).getTime() - new Date(left.created_at || 0).getTime();
}));

function statusLabel(status) {
	return t(`transfer.status.${status}`) || status;
}

function modeLabel(mode) {
	return t(`transfer.modes.${mode}`) || mode;
}

function formatBytes(value) {
	if (!value) return '0 B';
	const units = ['B', 'KB', 'MB', 'GB', 'TB'];
	let amount = Number(value);
	let index = 0;
	while (amount >= 1024 && index < units.length - 1) {
		amount /= 1024;
		index += 1;
	}
	return `${amount.toFixed(amount >= 10 || index === 0 ? 0 : 1)} ${units[index]}`;
}

function formatDate(value) {
	if (!value) return '-';
	return new Intl.DateTimeFormat(undefined, {
		month: 'short',
		day: 'numeric',
		hour: '2-digit',
		minute: '2-digit',
	}).format(new Date(value));
}

function iconForStatus(status) {
	if (status === 'completed') return IconCircleCheck;
	if (status === 'failed' || status === 'partially_completed') return IconRefresh;
	if (status === 'cancelled' || status === 'skipped') return IconX;
	if (activeStatuses.has(status)) return IconLoader2;
	return IconClockHour4;
}

function statusClass(status) {
	if (status === 'completed') return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-200';
	if (status === 'failed' || status === 'partially_completed') return 'bg-red-50 text-red-700 dark:bg-red-500/15 dark:text-red-200';
	if (status === 'cancelled' || status === 'skipped') return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
	return 'bg-[#e8f0fe] text-[#174ea6] dark:bg-sky-500/15 dark:text-sky-200';
}

async function retryTransfer(id) {
	await transferStore.retryTransfer(id);
	await transferStore.loadTransfers();
}

async function cancelTransfer(id) {
	await transferStore.cancelTransfer(id);
	await transferStore.loadTransfers();
}

onMounted(async () => {
	await transferStore.loadTransfers();
	if (transferStore.activeTransfers.length) {
		transferStore.startPolling();
	}
});

onBeforeUnmount(() => {
	transferStore.stopPolling();
});
</script>

<template>
	<DriveShell current-section="transfers">
		<main class="min-h-[calc(100vh-84px)] rounded-[24px] bg-white px-4 py-[18px] text-[#202124] dark:bg-slate-800 dark:text-slate-100 sm:px-6">
			<div class="mb-5 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
				<div>
					<h1 class="text-2xl font-normal">{{ t('transfer.historyTitle') }}</h1>
					<p class="mt-1 text-sm text-[#5f6368] dark:text-slate-400">{{ t('transfer.historySubtitle') }}</p>
				</div>
				<button type="button" class="inline-flex h-10 items-center justify-center gap-2 rounded-full border border-[#e0e3e7] px-4 text-sm font-semibold text-[#3c4043] transition hover:bg-[#f8fafd] dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-900" @click="transferStore.loadTransfers()">
					<IconRotateClockwise :size="17" :stroke="2" />
					<span>{{ t('common.refresh') }}</span>
				</button>
			</div>

			<p v-if="error" class="mb-4 rounded-2xl bg-[#fce8e6] px-4 py-3 text-sm text-[#c5221f] dark:bg-red-950/40 dark:text-red-300">{{ error }}</p>

			<div v-if="isLoading && !sortedTransfers.length" class="rounded-2xl border border-dashed border-[#dadce0] px-5 py-10 text-center text-sm text-[#5f6368] dark:border-slate-700 dark:text-slate-400">
				{{ t('common.loading') }}
			</div>
			<div v-else-if="!sortedTransfers.length" class="rounded-2xl border border-dashed border-[#dadce0] px-5 py-10 text-center text-sm text-[#5f6368] dark:border-slate-700 dark:text-slate-400">
				{{ t('transfer.emptyHistory') }}
			</div>

			<div v-else class="grid gap-3">
				<article v-for="transfer in sortedTransfers" :key="transfer.id" class="rounded-2xl border border-[#e0e3e7] bg-[#fbfcff] p-4 dark:border-slate-700 dark:bg-slate-900">
					<div class="grid gap-4 lg:grid-cols-[minmax(0,1fr)_220px] lg:items-center">
						<div class="min-w-0">
							<div class="mb-3 flex flex-wrap items-center gap-2">
								<span class="inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-semibold" :class="statusClass(transfer.status)">
									<component :is="iconForStatus(transfer.status)" :size="14" :stroke="2" :class="activeStatuses.has(transfer.status) ? 'animate-spin' : ''" />
									{{ statusLabel(transfer.status) }}
								</span>
								<span class="rounded-full bg-[#f1f3f4] px-2.5 py-1 text-xs font-semibold text-[#5f6368] dark:bg-slate-800 dark:text-slate-300">{{ modeLabel(transfer.mode) }}</span>
								<span class="text-xs text-[#7b8087] dark:text-slate-500">{{ formatDate(transfer.created_at) }}</span>
							</div>
							<div class="grid gap-2 text-sm sm:grid-cols-[minmax(0,1fr)_24px_minmax(0,1fr)] sm:items-center">
								<p class="truncate font-semibold">{{ transfer.source_file_name }}</p>
								<IconArrowRight :size="17" :stroke="2" class="hidden text-[#5f6368] dark:text-slate-400 sm:block" />
								<p class="truncate text-[#5f6368] dark:text-slate-300">{{ transfer.destination_virtual_path }}</p>
							</div>
							<div class="mt-4 h-2 overflow-hidden rounded-full bg-[#e8eaed] dark:bg-slate-800">
								<div class="h-full rounded-full bg-[#1a73e8] transition-all dark:bg-sky-400" :style="{ width: `${Math.min(100, transfer.progress_percentage || 0)}%` }"></div>
							</div>
							<div class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-[#5f6368] dark:text-slate-400">
								<span>{{ transfer.progress_percentage || 0 }}%</span>
								<span>{{ transfer.completed_items }} / {{ transfer.total_items || 1 }} {{ t('transfer.items') }}</span>
								<span>{{ formatBytes(transfer.transferred_bytes) }} / {{ formatBytes(transfer.total_bytes) }}</span>
								<span v-if="transfer.error_message" class="text-[#c5221f] dark:text-red-300">{{ transfer.error_message }}</span>
							</div>
						</div>

						<div class="flex flex-wrap justify-start gap-2 lg:justify-end">
							<button v-if="retryableStatuses.has(transfer.status)" type="button" class="inline-flex h-9 items-center gap-2 rounded-full bg-[#1a73e8] px-4 text-sm font-semibold text-white transition hover:bg-[#1765cc] dark:bg-[#3b82f6]" @click="retryTransfer(transfer.id)">
								<IconRefresh :size="16" :stroke="2" />
								<span>{{ t('common.retry') }}</span>
							</button>
							<button v-if="cancellableStatuses.has(transfer.status)" type="button" class="inline-flex h-9 items-center gap-2 rounded-full border border-[#e0e3e7] px-4 text-sm font-semibold text-[#c5221f] transition hover:bg-[#fce8e6] dark:border-slate-700 dark:text-red-300 dark:hover:bg-red-950/30" @click="cancelTransfer(transfer.id)">
								<IconX :size="16" :stroke="2" />
								<span>{{ t('common.cancel') }}</span>
							</button>
						</div>
					</div>
				</article>
			</div>
		</main>
	</DriveShell>
</template>
