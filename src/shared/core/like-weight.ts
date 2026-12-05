/**
 * Like weight, SRS sheet "Cách tính" §9.
 * weight = 0 for new (< 7 days), unverified, self or banned likers;
 * otherwise f_fast × f_pair.
 */
export interface LikeWeightParams {
  minAccountAgeDays: number;
  fastLikeMs: number;
  fastLikeFactor: number;
}

export const DEFAULT_LIKE_WEIGHT_PARAMS: LikeWeightParams = {
  minAccountAgeDays: 7,
  fastLikeMs: 2_000,
  fastLikeFactor: 0.3,
};

export type LikeWeightReason =
  "new_account" | "unverified" | "self_like" | "banned" | "fast_like" | "pair_decay" | null;

export interface LikeWeightInput {
  likerAccountAgeDays: number;
  likerVerified: boolean;
  likerBanned: boolean;
  isSelfLike: boolean;
  dwellMs: number;
  /** 1-based order of this liker's likes for the same creator within the last 30 days. */
  pairIndex: number;
}

export function likeWeight(
  input: LikeWeightInput,
  params: LikeWeightParams = DEFAULT_LIKE_WEIGHT_PARAMS,
): { weight: number; reason: LikeWeightReason } {
  if (input.isSelfLike) return { weight: 0, reason: "self_like" };
  if (input.likerBanned) return { weight: 0, reason: "banned" };
  if (input.likerAccountAgeDays < params.minAccountAgeDays)
    return { weight: 0, reason: "new_account" };
  if (!input.likerVerified) return { weight: 0, reason: "unverified" };

  const fast = input.dwellMs < params.fastLikeMs;
  const fFast = fast ? params.fastLikeFactor : 1;
  const n = Math.max(1, Math.floor(input.pairIndex));
  const fPair = 1 / n;
  const weight = round4(fFast * fPair);
  const reason: LikeWeightReason = fast ? "fast_like" : n > 1 ? "pair_decay" : null;
  return { weight, reason };
}

const round4 = (x: number) => Math.round(x * 10_000) / 10_000;
