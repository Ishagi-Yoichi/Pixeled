import { lazy, Suspense } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Route, Routes } from "react-router-dom";
import { Toaster as Sonner } from "../components/ui/sonner";
import { Toaster } from "../components/ui/toaster";
import { TooltipProvider } from "../components/ui/tooltip";
import Index from "./pages/Index.tsx";
import EditorPage from "./pages/Editor.tsx";
import PricingPage from "./pages/Pricing.tsx";
import Signup from "./pages/Signup.tsx";
import Signin from "./pages/Signin.tsx";
import NotFound from "./pages/NotFound.tsx";
import ProtectedRoute from "../components/ProtectedRoute.tsx";

const queryClient = new QueryClient();
const ImageEditor =
  typeof OffscreenCanvas === "function" && typeof createImageBitmap === "function"
    ? lazy(() => import("./image-studio/ImageStudio.tsx"))
    : lazy(() => import("./pages/ImageEditor.tsx"));
const EpisodeStudio = lazy(() => import("./pages/EpisodeStudio.tsx"));
const VideoEditor = lazy(async () => ({
  default: (await import("./pages/VideoEditor.tsx")).VideoEditor,
}));

const App = () => (
  <QueryClientProvider client={queryClient}>
    <TooltipProvider>
      <Toaster />
      <Sonner />
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/auth/signup" element={<Signup />} />
          <Route path="/auth/signin" element={<Signin />} />
          <Route
            path="/editor/image"
            element={
              <ProtectedRoute>
                <Suspense fallback={<p role="status">Loading Image Studio…</p>}>
                  <ImageEditor />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/editor"
            element={
              <ProtectedRoute>
                <EditorPage />
              </ProtectedRoute>
            }
          />
          <Route path="/pricing" element={<PricingPage />} />
          <Route
            path="/editor/episodes"
            element={
              <ProtectedRoute>
                <Suspense fallback={<p role="status">Loading Episode Studio…</p>}>
                  <EpisodeStudio />
                </Suspense>
              </ProtectedRoute>
            }
          />
          <Route
            path="/editor/video"
            element={
              <Suspense fallback={<p role="status">Loading video tools…</p>}>
                <VideoEditor />
              </Suspense>
            }
          />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </BrowserRouter>
    </TooltipProvider>
  </QueryClientProvider>
);

export default App;
