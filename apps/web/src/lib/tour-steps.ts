// All onboarding-tour copy lives here. Edit freely; keep each step short and plain.
// `target` is the value of a `data-tour="..."` attribute in the components. When the target is
// missing or hidden (no wallet, narrow screen, grid still loading), `ifMissing` decides whether the
// step is shown centered on the page or skipped.

export type TourStep = {
  id: string;
  target?: string;
  ifMissing: "center" | "skip";
  title: string;
  body: string;
};

export const TOUR_FINISH_LABEL = "Place your first bid";

export const TOUR_STEPS: TourStep[] = [
  {
    id: "welcome",
    ifMissing: "center",
    title: "Welcome to PriceLand",
    body: "Own a slice of Bitcoin's price as land. When BTC trades inside your price band during your hour, you earn rent. Here's a one-minute tour.",
  },
  {
    id: "devnet",
    target: "devnet-banner",
    ifMissing: "skip",
    title: "Play money on devnet",
    body: "Everything runs live on Solana devnet. Devnet USDC has no value, so bid freely.",
  },
  {
    id: "wallet",
    target: "wallet",
    ifMissing: "skip",
    title: "Your wallet",
    body: "Connect a Solana wallet set to devnet. Once connected, your address and USDC balance show here.",
  },
  {
    id: "faucets",
    target: "faucets",
    ifMissing: "center",
    title: "Get devnet USDC and SOL",
    body: "Use the faucets for free devnet USDC to bid with and a little SOL for fees. The links sit next to your wallet once you connect.",
  },
  {
    id: "chart",
    target: "chart",
    ifMissing: "skip",
    title: "Live BTC price",
    body: "BTC/USD comes from Chainlink and is shown live in the header. The lines on the chart mark the 0.1% price bands you can own.",
  },
  {
    id: "grid",
    target: "grid",
    ifMissing: "center",
    title: "The land grid",
    body: "Rows are 0.1% price bands, columns are hours. The highlighted row is where BTC trades right now.",
  },
  {
    id: "cell",
    target: "cell",
    ifMissing: "skip",
    title: "Bid on a slot",
    body: "Each cell is one band for one hour, won in an open USDC auction that ends when the hour starts. Click a cell to open it and bid. A new bid must beat the top bid by 5-10%, less for busy slots near the price.",
  },
  {
    id: "lock",
    target: "hour",
    ifMissing: "center",
    title: "Lock it in",
    body: "In the last 10 minutes before an hour starts, anyone can lock a slot at 1.2x the top bid plus a 5% fee. That ends its auction at once.",
  },
  {
    id: "rent",
    target: "rent-pool",
    ifMissing: "center",
    title: "The rent pool",
    body: "An hour's winning bids, minus 10%, form its rent pool. It's paid to owners by how long BTC sits in their band, checked on Chainlink about every 3 seconds.",
  },
  {
    id: "my-land",
    target: "nav-my-land",
    ifMissing: "center",
    title: "My land",
    body: "Claim your rent here after an hour ends. If you're outbid, your money goes to your refund balance. Withdraw it here any time.",
  },
  {
    id: "pools",
    target: "nav-pools",
    ifMissing: "center",
    title: "Pools",
    body: "Rent for time BTC spends in unowned slots goes to the event pool. Bands above the all-time high are frontier land: a cheap bet on a breakout.",
  },
];
