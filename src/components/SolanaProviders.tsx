"use client";

import {
  autoDiscover,
  createClientStore,
  createInitialClientState,
  createWalletRegistry,
  type SolanaClient,
  type WalletSession,
} from "@solana/client";
import { SolanaProvider } from "@solana/react-hooks";
import { useState, type ReactNode } from "react";

/**
 * Wallet-Standard-only SolanaClient using @solana/client primitives
 * (autoDiscover + createWalletRegistry + createDefaultClientStore) without
 * firing background browser RPC warmup probes, keeping CSP `connect-src 'self'`
 * 100% violation-free with zero client RPC URL exposure.
 */
function createWalletOnlySolanaClient(): SolanaClient {
  const endpoint =
    "https://api.mainnet-beta.solana.com" as SolanaClient["config"]["endpoint"];
  const initialState = createInitialClientState({
    commitment: "confirmed",
    endpoint: endpoint!,
    websocketEndpoint:
      "wss://api.mainnet-beta.solana.com" as NonNullable<
        SolanaClient["config"]["websocketEndpoint"]
      >,
  });

  const store = createClientStore({
    ...initialState,
    cluster: {
      ...initialState.cluster,
      status: { status: "ready", latencyMs: 0 },
    },
  });

  const discovered = autoDiscover();
  const connectors = createWalletRegistry(discovered);

  let activeSession: WalletSession | null = null;
  let unsubAccounts: (() => void) | null = null;

  const disabledRpc = async () => {
    throw new Error("Client-side RPC disabled; Halvera executes all chain ops server-side.");
  };

  const client: SolanaClient = {
    config: {
      cluster: "mainnet",
      commitment: "confirmed",
      endpoint,
      walletConnectors: discovered,
    },
    connectors,
    store,
    runtime: {
      rpc: {} as SolanaClient["runtime"]["rpc"],
      rpcSubscriptions: {} as SolanaClient["runtime"]["rpcSubscriptions"],
    },
    actions: {
      async connectWallet(connectorId, options) {
        const connector = connectors.get(connectorId);
        if (!connector) {
          throw new Error(`Wallet connector "${connectorId}" not found.`);
        }
        store.setState((prev) => ({
          ...prev,
          wallet: {
            status: "connecting",
            connectorId,
            autoConnect: options?.autoConnect,
          },
          lastUpdatedAt: Date.now(),
        }));
        try {
          const session = await connector.connect(options);
          unsubAccounts?.();
          activeSession = session;
          if (session.onAccountsChanged) {
            unsubAccounts = session.onAccountsChanged((accounts) => {
              const nextAccount = accounts[0];
              if (!nextAccount) {
                activeSession = null;
                store.setState((prev) => ({
                  ...prev,
                  wallet: { status: "disconnected" },
                  lastUpdatedAt: Date.now(),
                }));
                return;
              }
              const updated: WalletSession = { ...session, account: nextAccount };
              activeSession = updated;
              store.setState((prev) => ({
                ...prev,
                wallet: {
                  status: "connected",
                  connectorId,
                  session: updated,
                  autoConnect: options?.autoConnect,
                },
                lastUpdatedAt: Date.now(),
              }));
            });
          }
          store.setState((prev) => ({
            ...prev,
            wallet: {
              status: "connected",
              connectorId,
              session,
              autoConnect: options?.autoConnect,
            },
            lastUpdatedAt: Date.now(),
          }));
          return session;
        } catch (error) {
          store.setState((prev) => ({
            ...prev,
            wallet: { status: "error", connectorId, error },
            lastUpdatedAt: Date.now(),
          }));
          throw error;
        }
      },
      async disconnectWallet() {
        unsubAccounts?.();
        unsubAccounts = null;
        const current = activeSession;
        activeSession = null;
        if (current) {
          await current.disconnect().catch(() => {});
        }
        store.setState((prev) => ({
          ...prev,
          wallet: { status: "disconnected" },
          lastUpdatedAt: Date.now(),
        }));
      },
      fetchAccount: disabledRpc as SolanaClient["actions"]["fetchAccount"],
      fetchBalance: disabledRpc as SolanaClient["actions"]["fetchBalance"],
      fetchLookupTable: disabledRpc as SolanaClient["actions"]["fetchLookupTable"],
      fetchLookupTables: disabledRpc as SolanaClient["actions"]["fetchLookupTables"],
      fetchNonceAccount: disabledRpc as SolanaClient["actions"]["fetchNonceAccount"],
      requestAirdrop: disabledRpc as SolanaClient["actions"]["requestAirdrop"],
      sendTransaction: disabledRpc as SolanaClient["actions"]["sendTransaction"],
      setCluster: async () => {},
    },
    watchers: {
      watchAccount: () => ({ abort: () => {} }),
      watchBalance: () => ({ abort: () => {} }),
      watchSignature: () => ({ abort: () => {} }),
    },
    helpers: {} as SolanaClient["helpers"],
    solTransfer: {} as SolanaClient["solTransfer"],
    SolTransfer: {} as SolanaClient["SolTransfer"],
    splToken: (() => ({})) as unknown as SolanaClient["splToken"],
    SplToken: (() => ({})) as unknown as SolanaClient["SplToken"],
    SplHelper: (() => ({})) as unknown as SolanaClient["SplHelper"],
    stake: {} as SolanaClient["stake"],
    transaction: {} as SolanaClient["transaction"],
    wsol: {} as SolanaClient["wsol"],
    prepareTransaction: disabledRpc as SolanaClient["prepareTransaction"],
    destroy() {
      unsubAccounts?.();
      const destroyFn = (discovered as { destroy?: () => void }).destroy;
      destroyFn?.();
    },
  };

  return client;
}

export function SolanaProviders({ children }: { children: ReactNode }) {
  const [client] = useState(() => createWalletOnlySolanaClient());

  return (
    <SolanaProvider client={client} query={false} walletPersistence={false}>
      {children}
    </SolanaProvider>
  );
}
