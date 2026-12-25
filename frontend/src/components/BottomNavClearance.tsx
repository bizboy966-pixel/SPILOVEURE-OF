import React, { createContext, useCallback, useContext, useRef, useState } from "react";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { floatingBottomNavContentGap, floatingBottomNavContentPadding } from "./floatingBottomNavStyles";

type BottomNavClearanceValue = {
  height: number;
  register: (key: object, height: number | null) => void;
};

const BottomNavClearanceContext = createContext<BottomNavClearanceValue>({
  height: 0,
  register: () => {},
});

export function BottomNavClearanceProvider({ children }: React.PropsWithChildren) {
  const measurements = useRef(new Map<object, number>());
  const [height, setHeight] = useState(0);

  const register = useCallback((key: object, nextHeight: number | null) => {
    if (nextHeight === null) measurements.current.delete(key);
    else measurements.current.set(key, nextHeight);

    const nextMax = Math.max(0, ...measurements.current.values());
    setHeight(current => current === nextMax ? current : nextMax);
  }, []);

  return (
    <BottomNavClearanceContext.Provider value={{ height, register }}>
      {children}
    </BottomNavClearanceContext.Provider>
  );
}

export function useBottomNavMeasurement() {
  return useContext(BottomNavClearanceContext);
}

export function useBottomNavContentPadding(): number {
  const { height } = useBottomNavMeasurement();
  const insets = useSafeAreaInsets();
  return height > 0
    ? Math.ceil(height + floatingBottomNavContentGap())
    : floatingBottomNavContentPadding(insets.bottom);
}
