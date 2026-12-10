import { lazy, Suspense } from "react";
import { HashRouter, Navigate, Route, Routes } from "react-router";
import { AuthProvider, useAuth } from "./lib/auth";
import { ExtensionProvider } from "./lib/extension";
import { ToastProvider } from "./components/toast";
import { AppLayout } from "./components/layout";
import { Button } from "./components/ui";
import { LoginPage } from "./pages/login";
import { SetPasswordPage } from "./pages/set-password";

// Route-level code splitting: login/set-password stay in the entry chunk, signed-in pages load on demand.
const HotelsPage = lazy(() => import("./pages/hotels").then((m) => ({ default: m.HotelsPage })));
const HotelDetailPage = lazy(() => import("./pages/hotel-detail").then((m) => ({ default: m.HotelDetailPage })));
const ReviewPage = lazy(() => import("./pages/review").then((m) => ({ default: m.ReviewPage })));
const JobsPage = lazy(() => import("./pages/jobs").then((m) => ({ default: m.JobsPage })));
const TeamPage = lazy(() => import("./pages/team").then((m) => ({ default: m.TeamPage })));
const SettingsPage = lazy(() => import("./pages/settings").then((m) => ({ default: m.SettingsPage })));
const Loading = () => <p className="p-6 text-xs text-slate-400">Loading...</p>;

function RequireAuth() {
  const { session, profile, loading, profileError, signOut } = useAuth();
  if (loading) return <Loading />;
  if (!session) return <Navigate to="/login" replace />;
  if (!profile || !profile.active) {
    return (
      <div className="mx-auto mt-24 max-w-sm space-y-3 rounded-lg border border-slate-200 bg-white p-5 text-xs" data-testid="no-profile">
        <p>{profile && !profile.active ? "Your account is not active yet (or was deactivated). An admin activates it on the Team page; then reload." : (profileError ?? "Loading profile...")}</p>
        <Button variant="outline" size="sm" onClick={() => void signOut()}>Sign out</Button>
      </div>
    );
  }
  return <AppLayout />;
}

function Shell() {
  const { session } = useAuth();
  return (
    <ExtensionProvider signedIn={Boolean(session)}>
      <Suspense fallback={<Loading />}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/set-password" element={<SetPasswordPage />} />
        <Route element={<RequireAuth />}>
          <Route index element={<HotelsPage />} />
          <Route path="hotels/:id" element={<HotelDetailPage />} />
          <Route path="review" element={<ReviewPage />} />
          <Route path="jobs" element={<JobsPage />} />
          <Route path="team" element={<TeamPage />} />
          <Route path="settings" element={<SettingsPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </Suspense>
    </ExtensionProvider>
  );
}

export function App() {
  return (
    <HashRouter>
      <ToastProvider>
        <AuthProvider>
          <Shell />
        </AuthProvider>
      </ToastProvider>
    </HashRouter>
  );
}
