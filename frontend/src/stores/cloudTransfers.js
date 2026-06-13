import { defineStore } from 'pinia';
import { api } from '../services/api';

const ACTIVE_STATUSES = new Set(['pending', 'queued', 'transferring']);

export const useCloudTransfersStore = defineStore('cloudTransfers', {
	state: () => ({
		transfers: [],
		activeDetails: new Map(),
		dismissedIds: new Set(),
		isLoading: false,
		error: null,
		pollTimer: null,
	}),
	getters: {
		activeTransfers: (state) => state.transfers.filter((transfer) => ACTIVE_STATUSES.has(transfer.status)),
	},
	actions: {
		async loadTransfers(options = {}) {
			this.isLoading = true;
			this.error = null;
			try {
				const { data } = await api.listCloudTransfers({ limit: 80, ...options });
				this.transfers = data;
				return data;
			} catch (error) {
				this.error = error.message;
				throw error;
			} finally {
				this.isLoading = false;
			}
		},
		async loadTransfer(id) {
			const { data } = await api.getCloudTransfer(id);
			this.activeDetails.set(id, data);
			const index = this.transfers.findIndex((item) => item.id === id);
			if (index === -1) {
				this.transfers.unshift(data);
			} else {
				this.transfers[index] = { ...this.transfers[index], ...data };
			}
			return data;
		},
		async createTransfer(payload) {
			const { data } = await api.createCloudTransfer(payload);
			this.transfers.unshift(data);
			this.startPolling();
			return data;
		},
		async retryTransfer(id) {
			const { data } = await api.retryCloudTransfer(id);
			const index = this.transfers.findIndex((item) => item.id === id);
			if (index !== -1) this.transfers[index] = data;
			this.startPolling();
			return data;
		},
		async cancelTransfer(id) {
			const { data } = await api.cancelCloudTransfer(id);
			const index = this.transfers.findIndex((item) => item.id === id);
			if (index !== -1) this.transfers[index] = data;
			return data;
		},
		dismissTransfer(id) {
			this.dismissedIds.add(id);
		},
		dismissAllTransfers() {
			for (const transfer of this.transfers) {
				this.dismissedIds.add(transfer.id);
			}
		},
		startPolling() {
			if (this.pollTimer) return;
			this.pollTimer = window.setInterval(async () => {
				try {
					await this.loadTransfers();
					if (!this.activeTransfers.length) {
						this.stopPolling();
					}
				} catch {
					this.stopPolling();
				}
			}, 1800);
		},
		stopPolling() {
			if (this.pollTimer) {
				window.clearInterval(this.pollTimer);
				this.pollTimer = null;
			}
		},
	},
});
