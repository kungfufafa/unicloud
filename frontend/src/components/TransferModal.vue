<script setup>
import { computed, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { useI18n } from 'vue-i18n';
import { IconArrowRight, IconCopy, IconDatabaseExport, IconLoader2, IconRefresh, IconX } from '@tabler/icons-vue';
import DestinationCloudPicker from './DestinationCloudPicker.vue';
import DestinationFolderPicker from './DestinationFolderPicker.vue';
import { useAccountManagementStore } from '../stores/accountManagement';
import { useCloudTransfersStore } from '../stores/cloudTransfers';

const { t } = useI18n();

const props = defineProps({
	open: { type: Boolean, default: false },
	sourceFile: { type: Object, default: null },
});

const emit = defineEmits(['close', 'created']);

const accountStore = useAccountManagementStore();
const transferStore = useCloudTransfersStore();
const { accounts } = storeToRefs(accountStore);

const mode = ref('copy');
const conflictStrategy = ref('keep_both');
const destinationAccountId = ref('');
const destinationFolderId = ref('');
const destinationPath = ref('/');
const destinationName = ref('');
const isSubmitting = ref(false);
const error = ref('');

const modeOptions = computed(() => [
	{ value: 'copy', label: t('transfer.modeCopy'), icon: IconCopy },
	{ value: 'move', label: t('transfer.modeMove'), icon: IconArrowRight },
	{ value: 'backup', label: t('transfer.modeBackup'), icon: IconDatabaseExport },
]);

const conflictOptions = computed(() => [
	{ value: 'keep_both', label: t('transfer.conflictKeepBoth') },
	{ value: 'skip', label: t('transfer.conflictSkip') },
	{ value: 'replace', label: t('transfer.conflictReplace') },
	{ value: 'rename', label: t('transfer.conflictRename') },
]);

const canSubmit = computed(() => {
	if (!props.sourceFile?.id || !destinationAccountId.value || isSubmitting.value) return false;
	if (conflictStrategy.value === 'rename' && !destinationName.value.trim()) return false;
	return true;
});

function resetForm() {
	mode.value = 'copy';
	conflictStrategy.value = 'keep_both';
	destinationFolderId.value = '';
	destinationPath.value = '/';
	destinationName.value = props.sourceFile?.file_name || '';
	error.value = '';
	const activeAccounts = accounts.value.filter((account) => account.status === 'active');
	const nonSource = activeAccounts.find((account) => account.id !== props.sourceFile?.cloud_account_id);
	destinationAccountId.value = (nonSource || activeAccounts[0])?.id || '';
}

async function submitTransfer() {
	if (!canSubmit.value) return;
	isSubmitting.value = true;
	error.value = '';
	try {
		const transfer = await transferStore.createTransfer({
			source_file_id: props.sourceFile.id,
			destination_account_id: destinationAccountId.value,
			destination_folder_id: destinationFolderId.value || null,
			destination_virtual_path: destinationPath.value,
			mode: mode.value,
			conflict_strategy: conflictStrategy.value,
			destination_name: conflictStrategy.value === 'rename' ? destinationName.value.trim() : null,
		});
		emit('created', transfer);
		emit('close');
	} catch (submitError) {
		error.value = submitError.message;
	} finally {
		isSubmitting.value = false;
	}
}

watch(() => props.open, async (isOpen) => {
	if (!isOpen) return;
	if (!accounts.value.length) {
		await accountStore.loadAccounts();
	}
	resetForm();
});

watch(() => props.sourceFile, () => {
	if (props.open) resetForm();
});
</script>

<template>
	<div v-if="open && sourceFile" class="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 px-4 py-8" @click="emit('close')">
		<section class="flex max-h-full w-full max-w-2xl flex-col overflow-hidden rounded-[28px] bg-[#fbfcff] text-[#202124] shadow-[0_24px_70px_rgba(32,33,36,0.28)] dark:bg-slate-900 dark:text-slate-100" @click.stop>
			<header class="flex items-start justify-between gap-4 border-b border-[#e3e8ee] px-6 py-5 dark:border-slate-800">
				<div class="min-w-0">
					<p class="text-sm font-medium text-[#5f6368] dark:text-slate-400">{{ t('transfer.title') }}</p>
					<h2 class="mt-1 truncate text-xl font-semibold">{{ sourceFile.file_name }}</h2>
				</div>
				<button type="button" class="grid size-9 place-items-center rounded-full text-[#5f6368] transition hover:bg-black/5 dark:text-slate-300 dark:hover:bg-white/8" :title="t('common.close')" @click="emit('close')">
					<IconX :size="19" :stroke="2.2" />
				</button>
			</header>

			<div class="custom-scrollbar grid gap-5 overflow-y-auto px-6 py-5">
				<div>
					<p class="mb-2 text-sm font-semibold">{{ t('transfer.mode') }}</p>
					<div class="grid grid-cols-3 gap-2">
						<button
							v-for="option in modeOptions"
							:key="option.value"
							type="button"
							class="flex h-20 flex-col items-center justify-center gap-2 rounded-2xl border text-sm font-semibold transition"
							:class="mode === option.value ? 'border-[#1a73e8] bg-[#e8f0fe] text-[#174ea6] dark:border-sky-400 dark:bg-sky-500/15 dark:text-sky-100' : 'border-[#e0e3e7] bg-white text-[#3c4043] hover:border-[#c7d2e0] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'"
							@click="mode = option.value"
						>
							<component :is="option.icon" :size="20" :stroke="2" />
							<span>{{ option.label }}</span>
						</button>
					</div>
				</div>

				<div>
					<p class="mb-2 text-sm font-semibold">{{ t('transfer.destinationCloud') }}</p>
					<DestinationCloudPicker v-model="destinationAccountId" :accounts="accounts" />
				</div>

				<div>
					<p class="mb-2 text-sm font-semibold">{{ t('transfer.destinationFolder') }}</p>
					<DestinationFolderPicker v-model="destinationFolderId" v-model:path="destinationPath" :account-id="destinationAccountId" />
				</div>

				<div>
					<p class="mb-2 text-sm font-semibold">{{ t('transfer.conflictStrategy') }}</p>
					<div class="grid grid-cols-2 gap-2 sm:grid-cols-4">
						<button
							v-for="option in conflictOptions"
							:key="option.value"
							type="button"
							class="min-h-11 rounded-2xl border px-3 text-sm font-semibold transition"
							:class="conflictStrategy === option.value ? 'border-[#1a73e8] bg-[#e8f0fe] text-[#174ea6] dark:border-sky-400 dark:bg-sky-500/15 dark:text-sky-100' : 'border-[#e0e3e7] bg-white text-[#3c4043] hover:border-[#c7d2e0] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200'"
							@click="conflictStrategy = option.value"
						>
							{{ option.label }}
						</button>
					</div>
				</div>

				<label v-if="conflictStrategy === 'rename'" class="grid gap-2 text-sm font-semibold">
					<span>{{ t('transfer.destinationName') }}</span>
					<input v-model="destinationName" class="h-11 rounded-2xl border border-[#dadce0] bg-white px-4 text-sm outline-none transition focus:border-[#1a73e8] dark:border-slate-700 dark:bg-slate-900 dark:focus:border-sky-400" type="text" />
				</label>

				<p v-if="error" class="rounded-2xl bg-[#fce8e6] px-4 py-3 text-sm text-[#c5221f] dark:bg-red-950/40 dark:text-red-300">{{ error }}</p>
			</div>

			<footer class="flex items-center justify-end gap-2 border-t border-[#e3e8ee] px-6 py-4 dark:border-slate-800">
				<button type="button" class="rounded-full px-4 py-2 text-sm font-semibold text-[#5f6368] transition hover:bg-black/5 dark:text-slate-300 dark:hover:bg-white/8" @click="emit('close')">{{ t('common.cancel') }}</button>
				<button type="button" class="inline-flex min-w-32 items-center justify-center gap-2 rounded-full bg-[#1a73e8] px-5 py-2.5 text-sm font-semibold text-white transition enabled:hover:bg-[#1765cc] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-[#3b82f6] dark:hover:bg-[#2563eb]" :disabled="!canSubmit" @click="submitTransfer">
					<IconLoader2 v-if="isSubmitting" :size="17" :stroke="2" class="animate-spin" />
					<IconRefresh v-else :size="17" :stroke="2" />
					<span>{{ t('transfer.startTransfer') }}</span>
				</button>
			</footer>
		</section>
	</div>
</template>
