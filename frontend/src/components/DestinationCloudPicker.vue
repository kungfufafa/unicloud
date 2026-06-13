<script setup>
import { computed } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconCheck, IconCloud } from '@tabler/icons-vue';

const { t } = useI18n();

const props = defineProps({
	accounts: { type: Array, required: true },
	modelValue: { type: String, default: '' },
});

const emit = defineEmits(['update:modelValue']);

const activeAccounts = computed(() => props.accounts.filter((account) => account.status === 'active'));

function providerLabel(provider) {
	const labels = {
		google_drive: t('providers.googleDrive'),
		onedrive: t('providers.oneDrive'),
		dropbox: t('providers.dropbox'),
		mega: t('providers.mega'),
		pcloud: t('providers.pcloud'),
		yandex: t('providers.yandex'),
		s3: t('providers.s3'),
	};
	return labels[provider] || provider;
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
</script>

<template>
	<div class="grid gap-2">
		<button
			v-for="account in activeAccounts"
			:key="account.id"
			type="button"
			class="grid min-h-16 grid-cols-[36px_minmax(0,1fr)_28px] items-center gap-3 rounded-2xl border px-3 text-left transition"
			:class="modelValue === account.id ? 'border-[#1a73e8] bg-[#e8f0fe] text-[#174ea6] dark:border-sky-400 dark:bg-sky-500/15 dark:text-sky-100' : 'border-[#e0e3e7] bg-white text-[#202124] hover:border-[#c7d2e0] dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:hover:border-slate-500'"
			@click="emit('update:modelValue', account.id)"
		>
			<span class="grid size-9 place-items-center rounded-xl bg-[#f1f3f4] text-[#5f6368] dark:bg-slate-800 dark:text-slate-300">
				<IconCloud :size="18" :stroke="2" />
			</span>
			<span class="min-w-0">
				<span class="block truncate text-sm font-semibold">{{ account.email }}</span>
				<span class="block truncate text-xs text-[#5f6368] dark:text-slate-400">{{ providerLabel(account.provider) }} · {{ formatBytes(Number(account.total_space || 0) - Number(account.used_space || 0)) }}</span>
			</span>
			<IconCheck v-if="modelValue === account.id" :size="20" :stroke="2.2" />
		</button>
	</div>
</template>
