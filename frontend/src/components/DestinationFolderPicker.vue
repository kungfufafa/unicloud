<script setup>
import { computed, ref, watch } from 'vue';
import { useI18n } from 'vue-i18n';
import { IconChevronRight, IconFolder, IconLoader2 } from '@tabler/icons-vue';
import { api } from '../services/api';
import TruncateMarquee from './TruncateMarquee.vue';

const { t } = useI18n();

const props = defineProps({
	accountId: { type: String, default: '' },
	modelValue: { type: String, default: '' },
	path: { type: String, default: '/' },
});

const emit = defineEmits(['update:modelValue', 'update:path']);

const folders = ref([]);
const isLoading = ref(false);
const error = ref('');
const breadcrumbs = ref([{ label: t('transfer.rootFolder'), path: '/', id: '' }]);

const currentPath = computed(() => props.path || '/');

function normalizePath(input = '/') {
	if (!input || input === '/') return '/';
	const prefixed = input.startsWith('/') ? input : `/${input}`;
	return prefixed.endsWith('/') ? prefixed : `${prefixed}/`;
}

function folderPath(folder) {
	return normalizePath(`${normalizePath(folder.virtual_path)}${folder.file_name}`);
}

function rebuildBreadcrumbs(path) {
	const normalized = normalizePath(path);
	if (normalized === '/') {
		breadcrumbs.value = [{ label: t('transfer.rootFolder'), path: '/', id: '' }];
		return;
	}
	const parts = normalized.replace(/^\/+|\/+$/g, '').split('/').filter(Boolean);
	let acc = '';
	breadcrumbs.value = [{ label: t('transfer.rootFolder'), path: '/', id: '' }, ...parts.map((part) => {
		acc = `${acc}/${part}`;
		return { label: part, path: `${acc}/`, id: '' };
	})];
}

async function loadFolders(path = currentPath.value) {
	if (!props.accountId) return;
	isLoading.value = true;
	error.value = '';
	try {
		const { data } = await api.listFiles(path, { account_id: props.accountId, folders: true });
		folders.value = data;
		rebuildBreadcrumbs(path);
	} catch (loadError) {
		error.value = loadError.message;
	} finally {
		isLoading.value = false;
	}
}

function openFolder(folder) {
	const nextPath = folderPath(folder);
	emit('update:modelValue', folder.id);
	emit('update:path', nextPath);
	loadFolders(nextPath);
}

function openBreadcrumb(crumb) {
	emit('update:modelValue', '');
	emit('update:path', crumb.path);
	loadFolders(crumb.path);
}

watch(() => props.accountId, () => {
	emit('update:modelValue', '');
	emit('update:path', '/');
	folders.value = [];
	if (props.accountId) loadFolders('/');
}, { immediate: true });
</script>

<template>
	<div class="rounded-2xl border border-[#e0e3e7] bg-white dark:border-slate-700 dark:bg-slate-900">
		<div class="flex min-h-11 flex-wrap items-center gap-1 border-b border-[#edf1f5] px-3 py-2 text-sm dark:border-slate-800">
			<button
				v-for="(crumb, index) in breadcrumbs"
				:key="`${crumb.path}-${index}`"
				type="button"
				class="inline-flex max-w-[160px] items-center gap-1 rounded-full px-2 py-1 text-[#5f6368] transition hover:bg-[#f8fafd] hover:text-[#1a73e8] dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-sky-300"
				@click="openBreadcrumb(crumb)"
			>
				<span class="truncate">{{ crumb.label }}</span>
				<IconChevronRight v-if="index < breadcrumbs.length - 1" :size="14" :stroke="2" />
			</button>
		</div>

		<div class="max-h-48 overflow-y-auto p-2">
			<div v-if="isLoading" class="flex items-center gap-2 px-3 py-4 text-sm text-[#5f6368] dark:text-slate-400">
				<IconLoader2 :size="17" :stroke="2" class="animate-spin" />
				<span>{{ t('common.loading') }}</span>
			</div>
			<p v-else-if="error" class="px-3 py-4 text-sm text-[#c5221f] dark:text-red-300">{{ error }}</p>
			<p v-else-if="!folders.length" class="px-3 py-4 text-sm text-[#5f6368] dark:text-slate-400">{{ t('transfer.noFolders') }}</p>
			<button
				v-for="folder in folders"
				v-else
				:key="folder.id"
				type="button"
				class="grid w-full grid-cols-[28px_minmax(0,1fr)_20px] items-center gap-2 rounded-xl px-3 py-2.5 text-left text-sm text-[#202124] transition hover:bg-[#f8fafd] dark:text-slate-100 dark:hover:bg-slate-800"
				@click="openFolder(folder)"
			>
				<IconFolder :size="18" :stroke="2" class="text-[#5f6368] dark:text-slate-400" />
				<TruncateMarquee :text="folder.file_name" />
				<IconChevronRight :size="16" :stroke="2" class="text-[#5f6368] dark:text-slate-400" />
			</button>
		</div>
	</div>
</template>
