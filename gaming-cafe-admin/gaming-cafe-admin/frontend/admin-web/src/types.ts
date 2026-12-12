export interface BranchRow { id: string; name: string; slug: string; addressLine1: string; addressLine2: string | null; city: string; state: string; postalCode: string; phone: string | null; whatsapp: string | null; email: string | null; googleMapsUrl: string | null; gstin: string | null; openingHours: Record<string, Array<{ open: string; close: string }>>; isActive: boolean; sortOrder: number }
export interface StationRow { id: string; branchId: string; branch: { id: string; name: string }; name: string; code: string; consoleType: string; consoleGeneration: string | null; screenSizeInches: string | null; screenType: string | null; maxPlayers: number; controllerCount: number; features: string[]; images: string[]; videoUrl: string | null; description: string | null; basePricePerHour: string; status: 'ACTIVE' | 'MAINTENANCE' | 'OFFLINE'; isActive: boolean; sortOrder: number; stationGames: Array<{ gameId: string }>; specifications?: Record<string, string> }
export interface GameRow { id: string; title: string; slug: string; genre: string; supportedConsoles: string[]; coverImageUrl: string | null; videoUrl: string | null; description: string | null; minPlayers: number; maxPlayers: number; ageRating: string | null; isMultiplayer: boolean; isFeatured: boolean; isActive: boolean; sortOrder: number; stationGames: Array<{ stationId: string }> }
export interface MenuCategoryRow { id: string; name: string; slug: string; sortOrder: number; isActive: boolean }
export interface MenuItemRow { id: string; categoryId: string; category: { id: string; name: string }; name: string; description: string | null; imageUrl: string | null; price: string; costPrice: string | null; taxRatePercent: string; isVeg: boolean; isAvailable: boolean; trackInventory: boolean; stockQuantity: number; lowStockThreshold: number; sortOrder: number; isActive: boolean }

/** Setup type names used in Setup management and the booking page. */
export const SETUP_TYPE_LABEL: Record<string, string> = { PS4: 'PS4 Gaming', PS5: 'PS5 Gaming', PS5_PRO: 'PS5 Pro Gaming', PC: 'PC Gaming', VR: 'VR Gaming', RACING_SIM: 'Racing Simulator' };
export const CONSOLE_LABEL: Record<string, string> = { PS4: 'PS4', PS5: 'PS5', PS5_PRO: 'PS5 Pro', PC: 'Gaming PC', VR: 'VR', RACING_SIM: 'Racing sim' };
export const minutesToHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
export const hhmmToMinutes = (v: string) => {
  const [h, m] = v.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
