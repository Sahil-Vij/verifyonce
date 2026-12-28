import { LazyMotion, MotionConfig } from "motion/react";
import { createContext, useContext, useState, type ReactNode } from "react";

const Ready = createContext(false);

/**
 * Whether the animation code has loaded. Before that, a hidden `initial` state would never be animated
 * into view, so use it as `initial={ready ? {...} : false}`.
 */
export const useMotionReady = () => useContext(Ready);

/**
 * Turns on `m.*` animations. Their code is a separate file that loads after the page, and until it
 * arrives things just change without moving. For people who ask for reduced motion, nothing slides.
 */
export function Motion({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const features = async () => {
    const { default: loaded } = await import("./motionFeatures.ts");
    setReady(true);
    return loaded;
  };
  return (
    <LazyMotion features={features} strict>
      <MotionConfig reducedMotion="user" transition={{ duration: 0.35, ease: [0.2, 0.8, 0.2, 1] }}>
        <Ready.Provider value={ready}>{children}</Ready.Provider>
      </MotionConfig>
    </LazyMotion>
  );
}
