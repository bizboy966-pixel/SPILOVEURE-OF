import React, { useEffect, useState } from "react";
import { ActivityIndicator, View } from "react-native";

/**
 * A screen whose program is downloaded apart from the application.
 *
 * Unlike React.lazy, a file already downloaded renders immediately: Suspense
 * would hold its placeholder for 300 ms on each first display.
 */
export function deferred<P extends object>(load: () => Promise<{ default: React.ComponentType<P> }>) {
  let Loaded: React.ComponentType<P> | null = null;
  let pending: Promise<void> | null = null;
  const preload = () => pending ||= load().then(
    (module) => { Loaded = module.default; },
    (error) => { pending = null; throw error; },
  );

  function Deferred(props: P) {
    const [, setReady] = useState(false);
    const [failure, setFailure] = useState<unknown>(null);
    useEffect(() => {
      if (Loaded) return;
      let active = true;
      preload().then(
        () => { if (active) setReady(true); },
        (error) => { if (active) setFailure(error); },
      );
      return () => { active = false; };
    }, []);
    if (failure) throw failure; // ChunkRecovery offers to reload
    if (Loaded) return <Loaded {...props} />;
    return <View style={{ flex: 1, minHeight: 120, alignItems: "center", justifyContent: "center" }}><ActivityIndicator /></View>;
  }

  return Object.assign(Deferred, { preload });
}
