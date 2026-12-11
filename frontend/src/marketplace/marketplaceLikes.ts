export type MarketplaceLikeListing = {
  id: string;
  liked_by_me?: boolean;
  likes_count?: number;
};

export type MarketplaceLikeState = {
  liked_by_me: boolean;
  likes_count: number;
};

type LikeResponse = MarketplaceLikeState;

type MarketplaceLikeControllerOptions = {
  request: (listingId: string) => Promise<LikeResponse>;
  onChange: (listingId: string, state: MarketplaceLikeState) => void;
  onError: (error: unknown) => void;
};

const stateFromListing = (listing: MarketplaceLikeListing): MarketplaceLikeState => ({
  liked_by_me: Boolean(listing.liked_by_me),
  likes_count: Math.max(0, Number(listing.likes_count) || 0),
});

export function createMarketplaceLikeController({
  request,
  onChange,
  onError,
}: MarketplaceLikeControllerOptions) {
  const states = new Map<string, MarketplaceLikeState>();
  const pending = new Set<string>();

  return {
    sync<T extends MarketplaceLikeListing>(listings: T[]): T[] {
      return listings.map(listing => {
        if (!pending.has(listing.id)) states.set(listing.id, stateFromListing(listing));
        const state = states.get(listing.id);
        return state ? { ...listing, ...state } : listing;
      });
    },

    toggle(listing: MarketplaceLikeListing, onlyLike = false): Promise<boolean> {
      const { id } = listing;
      if (pending.has(id)) return Promise.resolve(false);

      const confirmed = states.get(id) || stateFromListing(listing);
      if (onlyLike && confirmed.liked_by_me) return Promise.resolve(false);

      const optimistic: MarketplaceLikeState = {
        liked_by_me: !confirmed.liked_by_me,
        likes_count: Math.max(0, confirmed.likes_count + (confirmed.liked_by_me ? -1 : 1)),
      };

      pending.add(id);
      states.set(id, optimistic);
      onChange(id, optimistic);

      return (async () => {
        try {
          const result = await request(id);
          const serverState = stateFromListing({ id, ...result });
          states.set(id, serverState);
          onChange(id, serverState);
          return true;
        } catch (error) {
          states.set(id, confirmed);
          onChange(id, confirmed);
          onError(error);
          return false;
        } finally {
          pending.delete(id);
        }
      })();
    },
  };
}
