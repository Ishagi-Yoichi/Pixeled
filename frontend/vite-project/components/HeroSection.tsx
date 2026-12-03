import { motion } from "framer-motion";
import { Link } from "react-router-dom";
import React from "react";
const blur = {
  hidden: { opacity: 0, filter: "blur(10px)", y: 24 },
  visible: (i: number) => ({
    opacity: 1,
    filter: "blur(0px)",
    y: 0,
    transition: {
      duration: 0.9,
      delay: i * 0.15,
      ease: [0.22, 1, 0.36, 1] as const,
    },
  }),
};

const HeroSection = () => {
  return (
    <section className="relative z-20 flex flex-col items-center justify-center min-h-screen px-6 text-center pt-20">
      <motion.h1
        custom={0}
        initial="hidden"
        animate="visible"
        variants={blur}
        className="font-ebr  text-5xl sm:text-6xl md:text-7xl font-extrabold text-foreground leading-[1.05] tracking-[-0.02em] max-w-[920px] text-shadow-hero"
        // style={{ fontWeight: 100 }}
      >
        Make the edit. Get the export.
      </motion.h1>

      <motion.p
        custom={1}
        initial="hidden"
        animate="visible"
        variants={blur}
        className="mt-6 text-lg md:text-xl max-w-[620px] leading-relaxed"
        style={{ color: "hsl(var(--text-secondary))" }}
      >
        Trim clips, grab frames, and extract audio in your browser. Resize,
        rotate, and adjust images with signed-in cloud exports.
      </motion.p>

      <motion.div
        custom={2}
        initial="hidden"
        animate="visible"
        variants={blur}
        className="mt-10 flex flex-wrap items-center justify-center gap-4"
      >
        <Link
          to="/editor/video"
          className="inline-flex items-center rounded-full px-10 py-4 text-base font-semibold text-primary-foreground bg-gradient-to-b from-gold-soft to-gold transition-transform duration-200 hover:scale-105 hover:brightness-110 glow-gold"
        >
          Open Video Tools
        </Link>
        <Link
          to="/editor/image"
          className="inline-flex items-center px-4 py-4 text-base font-medium transition-colors duration-200 hover:text-foreground"
          style={{ color: "hsl(var(--text-secondary))" }}
        >
          <span className="border-b border-gold/40">Edit an Image</span>
        </Link>
      </motion.div>

      <motion.p
        custom={3}
        initial="hidden"
        animate="visible"
        variants={blur}
        className="mt-5 text-xs"
        style={{ color: "hsl(var(--text-muted))" }}
      >
        Free video tools · No account required
      </motion.p>
    </section>
  );
};

export default HeroSection;
