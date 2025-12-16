// This file is deprecated. Please use api.ts to fetch real data from the backend.
export const fetchInventory = async () => [];
export const fetchMovements = async () => [];
export const fetchStats = async () => ({
    totalInventoryCount: 0,
    lowStockItems: 0,
    pendingReturns: 0,
    monthlyMovement: []
});
