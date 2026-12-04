import { formatUsd, USD_STORAGE_PER_TIB_MONTH } from '../utils/estimate-cost'

export const IPFS2FILECOIN_SEO = {
  title: 'IPFS to Filecoin | Move Your Pinned Data Without Changing Your CIDs',
  description: `Move pinned IPFS data to Filecoin warm storage. Same CIDs, ${formatUsd(USD_STORAGE_PER_TIB_MONTH)} per TiB per month for two copies, and an onchain receipt you can verify yourself.`,
} as const
