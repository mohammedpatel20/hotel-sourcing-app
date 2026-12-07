import { HashRouter, Navigate, Route, Routes } from "react-router";
import { AuthProvider, useAuth } from "./lib/auth";
import { ExtensionProvider } from "./lib/extension";
import { ToastProvider } from "./components/toast";
import { AppLayout } from "./components/layout";
import { Button } from "./components/ui";
import { LoginPage } from "./pages/login";
import { HotelsPage } from "./pages/hotels";
import { HotelDetailPage } from "./pages/hotel-detail";
import { ReviewPage } from "./pages/review";
import { JobsPage } from "./pages/jobs";
import { TeamPage } from "./pages/team";
import { SettingsPage } from "./pages/settings";

function RequireAuth() {
  const { session, profile, loading, profileError, signOut } = useAuth();
  if (loading) return <p className="p-6 text-xs text-slate-400">Loading...</p>;
  if (!session) return <Navigate to="/login" replace />;
  if (!profile || !profile.active) {
    return (
      <div className="mx-auto mt-24 max-w-sm space-y-3 rounded-lg border border-slate-200 bg-white p-5 text-xs" data-testid="no-profile">
        <p>{profile && !profile.active ? "Your account is deactivated." : (profileError ?? "Loading profile...")}</p>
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
      <Routes>
        <Route path="/login" element={<LoginPage />} />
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
