
import React, { useCallback, useEffect, useState } from 'react';
import { HashRouter as Router, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { Analytics } from '@vercel/analytics/react';
import Layout from './components/Layout';
import Dashboard from './pages/Dashboard';
import Parties from './pages/Parties';
import Bills from './pages/Bills';
import Sales from './pages/Sales';
import Stock from './pages/Stock';
import Masters from './pages/Masters';
import Reports from './pages/Reports';
import Purchases from './pages/Purchases';
import AdditionalCharges from './pages/AdditionalCharges';
import Cashbook from './pages/Cashbook';
import Payments from './pages/Payments';
import Auth from './pages/Auth';
import Companies from './pages/Companies';
import DeliveryChallans from './pages/DeliveryChallans';
import PurchaseOrders from './pages/PurchaseOrders';
import StockGroups from './pages/StockGroups';
import Godowns from './pages/Godowns';
import { CompanyProvider, useCompany } from './context/CompanyContext';
import { LicenseProvider, useLicense } from './context/LicenseContext';
import { SecurityDemoProvider } from './context/SecurityDemoContext';
import { DeviceVerificationProvider, useDeviceVerification } from './context/DeviceVerificationContext';
import { DeviceVerificationGate } from './components/DeviceVerificationGate';
import { LaunchLockGate } from './components/LaunchLockGate';
import { LicenseBeaconGate } from './components/LicenseBeaconGate';
import { TrialPlanGate } from './components/TrialPlanGate';
import type { EntitlementKey } from './lib/licensing';
import { DesktopStandaloneTitleBar } from './components/DesktopWindowControls';
import { SplashScreen } from './components/SplashScreen';
import { isElectron } from './utils/electronHelper';
import { supabase, isNetworkError, isEffectivelyOffline, readPersistedSupabaseSession, refreshSessionOnReconnect } from './lib/supabase';
import { Database, AlertCircle } from 'lucide-react';

const RestrictedModuleRoute: React.FC<{ feature: EntitlementKey; children: React.ReactNode }> = ({
  feature,
  children,
}) => {
  const { hasEntitlement, isLicenseResolved } = useLicense();
  if (!isLicenseResolved) {
    return (
      <div className="flex-1 flex items-center justify-center p-12">
        <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-primary"></div>
      </div>
    );
  }
  if (!hasEntitlement(feature)) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
};

// Ensures startup splash plays strictly once per initial application startup
let hasPlayedStartupSplash = false;

const AppContent = () => {
  const [session, setSession] = useState<any>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [dbError, setDbError] = useState<string | null>(null);
  const [splashDone, setSplashDone] = useState(() => hasPlayedStartupSplash);
  const handleSplashComplete = useCallback(() => {
    hasPlayedStartupSplash = true;
    setSplashDone(true);
  }, []);
  
  const { activeCompany, loading: companyLoading } = useCompany();
  const { isDeviceVerified, isCheckingDevice, currentUserId } = useDeviceVerification();
  const location = useLocation();
  const desktopMode = isElectron();

  useEffect(() => {
    const checkSchema = async (sess: any) => {
      if (!sess) return;
      if (isEffectivelyOffline()) {
        setDbError(null);
        return;
      }
      try {
        const { error } = await supabase.from('companies').select('id').limit(1);
        if (error) {
          if (error.message?.includes('not found') || error.message?.includes('does not exist')) {
            setDbError("SCHEMA_MISSING");
          } else if (isNetworkError(error)) {
            console.warn("Schema check offline / connection warning:", error.message || error);
            setDbError(null);
          }
        } else {
          setDbError(null);
        }
      } catch (e: any) {
        if (isNetworkError(e)) {
          console.warn("Schema check offline / connection warning:", e?.message || e);
          setDbError(null);
        } else {
          console.error("Schema check error:", e);
        }
      }
    };

    const initAuth = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        
        if (error) {
          if (isNetworkError(error)) {
            console.warn("Auth init session offline warning:", error.message || error);
            const persisted = readPersistedSupabaseSession();
            setSession(persisted);
            setAuthLoading(false);
            return;
          } else {
            console.error("Auth init session error:", error);
            localStorage.removeItem('local_session_user');
            setSession(null);
            setAuthLoading(false);
            return;
          }
        }

        const currentSession = data?.session || null;
        setSession(currentSession);
        if (currentSession) {
          await checkSchema(currentSession);
        }
      } catch (e: any) {
        if (isNetworkError(e)) {
          console.warn("Auth init session offline unexpected warning:", e?.message || e);
          const persisted = readPersistedSupabaseSession();
          setSession(persisted);
        } else {
          console.error("Auth init unexpected error:", e);
        }
      } finally {
        setAuthLoading(false);
      }
    };

    initAuth();

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event: any, newSession: any) => {
      if (event === 'SIGNED_OUT') {
        localStorage.removeItem('local_session_user');
        localStorage.removeItem('use_offline_mode');
        localStorage.removeItem('activeCompanyId');
        localStorage.removeItem('activeCompanyName');
        setSession(null);
        setDbError(null);
        return;
      }

      if (newSession) {
        setSession(newSession);
        if (event === 'SIGNED_IN') {
          checkSchema(newSession);
        }
      } else {
        const persisted = readPersistedSupabaseSession();
        if (persisted && isEffectivelyOffline()) {
          setSession(persisted);
        } else {
          setSession(null);
        }
      }
    });

    const handleOnline = async () => {
      const refreshed = await refreshSessionOnReconnect();
      if (refreshed) {
        setSession(refreshed);
        await checkSchema(refreshed);
      }
    };

    window.addEventListener('online', handleOnline);

    return () => {
      subscription.unsubscribe();
      window.removeEventListener('online', handleOnline);
    };
  }, []);

  const authenticated = !!session;
  const sessionUserId = session?.user?.id ?? null;
  const isDeviceAligned = !authenticated || currentUserId === sessionUserId;
  const isBootLoading =
    authLoading ||
    (authenticated && (!isDeviceAligned || isCheckingDevice || (isDeviceVerified && companyLoading)));

  const splashOverlay = !splashDone ? (
    <SplashScreen isAppReady={!isBootLoading} onComplete={handleSplashComplete} />
  ) : null;

  const isOfflineMode = typeof window !== 'undefined' && (
    localStorage.getItem('use_offline_mode') === 'true' ||
    localStorage.getItem('local_session_user') !== null ||
    isEffectivelyOffline()
  );

  const renderMainContent = () => {
    if (isBootLoading) {
      return (
        <div className="h-screen w-screen flex flex-col bg-[#FAFAFB] dark:bg-[#0B0F19] overflow-hidden">
          {splashDone && desktopMode && <DesktopStandaloneTitleBar />}
          {splashDone && (
            <div className="flex-1 flex items-center justify-center">
              <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-primary"></div>
            </div>
          )}
        </div>
      );
    }

    if ((dbError === "CONNECTION_ERROR" && !isOfflineMode) || (session && dbError === "SCHEMA_MISSING")) {
    const isConnectionError = dbError === "CONNECTION_ERROR";
    return (
      <div className="h-screen flex flex-col bg-slate-50 overflow-hidden">
        {desktopMode && <DesktopStandaloneTitleBar />}
        <div className="flex-1 overflow-y-auto flex items-center justify-center p-6">
        <div className="max-w-2xl w-full bg-white rounded-xl shadow-sm border border-slate-200 p-8 text-center">
          <div className="w-16 h-16 bg-primary/10 rounded-full flex items-center justify-center mx-auto mb-6">
            {isConnectionError ? <AlertCircle className="w-8 h-8 text-red-500" /> : <Database className="w-8 h-8 text-primary" />}
          </div>
          <h1 className="text-2xl font-bold text-slate-900 mb-2 capitalize">
            {isConnectionError ? "Connection Error" : "Database Setup Required"}
          </h1>
          <p className="text-slate-500 mb-8 capitalize">
            {isConnectionError 
              ? "Unable to reach the server. Please check your internet connection or ensure the Supabase project is active." 
              : "Required tables haven't been created yet."}
          </p>
          
          {!isConnectionError && (
            <div className="bg-slate-50 rounded-lg border border-slate-200 p-5 text-left mb-6">
              <p className="text-sm font-medium text-slate-900 mb-1.5">
                Controlled Migration Required
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                Database schema initialization must be applied by an administrator through your controlled Supabase migration scripts rather than from the client application. Once migrations are applied, refresh this page.
              </p>
            </div>
          )}
          
          <div className="flex flex-col sm:flex-row items-center justify-center gap-4">
            <button onClick={() => window.location.reload()} className="px-8 py-3 bg-primary text-white font-medium rounded-lg hover:bg-primary-dark">
              {isConnectionError ? "Retry Connection" : "Refresh After Migration"}
            </button>
            <button 
              onClick={() => {
                localStorage.setItem('use_offline_mode', 'true');
                window.location.reload();
              }} 
              className="px-8 py-3 bg-slate-100 hover:bg-slate-200 text-slate-700 font-medium rounded-lg border border-slate-200 capitalize"
            >
              Continue in Offline/Local Mode
            </button>
          </div>
        </div>
        </div>
      </div>
    );
    }

    const isLayoutActive =
      authenticated &&
      isDeviceVerified &&
      Boolean(activeCompany) &&
      !['/login', '/setup', '/companies'].includes(location.pathname);

    const showStandaloneDesktopBar = desktopMode && !isLayoutActive;
    const isWorkspaceSelectorRoute = location.pathname === '/companies';

    return (
    <div
      className={
        showStandaloneDesktopBar
          ? `flex flex-col h-screen overflow-hidden ${isWorkspaceSelectorRoute ? 'bg-[#F7F8FC] dark:bg-slate-950' : ''}`
          : undefined
      }
    >
      {showStandaloneDesktopBar && (
        <DesktopStandaloneTitleBar variant={isWorkspaceSelectorRoute ? 'workspace' : 'default'} />
      )}
      <div className={showStandaloneDesktopBar ? 'flex-1 min-h-0 overflow-y-auto' : undefined}>
      <Routes>
        <Route path="/login" element={authenticated ? <Navigate to="/" replace /> : <Auth />} />
        <Route path="/setup" element={authenticated ? <Navigate to="/" replace /> : <Auth />} />
        <Route 
          path="/companies" 
          element={
            authenticated ? (
              <LaunchLockGate>
                <DeviceVerificationGate>
                  <LicenseBeaconGate>
                    <TrialPlanGate>
                      <Companies />
                    </TrialPlanGate>
                  </LicenseBeaconGate>
                </DeviceVerificationGate>
              </LaunchLockGate>
            ) : (
              <Navigate to="/login" replace />
            )
          } 
        />
        
        <Route 
          path="/" 
          element={
            authenticated ? (
              <LaunchLockGate>
                <DeviceVerificationGate>
                  <LicenseBeaconGate>
                    <TrialPlanGate>
                      {activeCompany ? <Layout /> : <Navigate to="/companies" replace />}
                    </TrialPlanGate>
                  </LicenseBeaconGate>
                </DeviceVerificationGate>
              </LaunchLockGate>
            ) : (
              <Navigate to="/login" replace />
            )
          }
        >
          <Route index element={<Dashboard />} />
          <Route path="masters" element={<Masters />} />
          <Route path="purchases" element={<Purchases />} />
          <Route path="bills" element={<Bills />} />
          <Route path="payments" element={<Navigate to="/receive-payment" replace />} />
          <Route path="receive-payment" element={<Payments typeFilter="Receipt" />} />
          <Route path="make-payment" element={<Payments typeFilter="Payment" />} />
          <Route path="sales" element={<Sales />} />
          <Route path="delivery-challan" element={<DeliveryChallans />} />
          <Route path="parties" element={<Parties />} />
          <Route path="cashbook" element={<Cashbook />} />
          <Route path="additional-charges" element={<AdditionalCharges />} />
          <Route path="stock" element={<Stock />} />
          <Route path="stock-groups" element={<RestrictedModuleRoute feature="stockGroups"><StockGroups /></RestrictedModuleRoute>} />
          <Route path="godowns" element={<RestrictedModuleRoute feature="godowns"><Godowns /></RestrictedModuleRoute>} />
          <Route path="purchase-orders" element={<RestrictedModuleRoute feature="purchaseOrders"><PurchaseOrders /></RestrictedModuleRoute>} />
          <Route path="reports" element={<Reports />} />
        </Route>
        
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      </div>
    </div>
    );
  };

  return (
    <>
      {renderMainContent()}
      {splashOverlay}
    </>
  );
};

const App = () => (
  <Router>
    <DeviceVerificationProvider>
      <SecurityDemoProvider>
        <LicenseProvider>
          <CompanyProvider>
            <AppContent />
            {!isElectron() && <Analytics />}
          </CompanyProvider>
        </LicenseProvider>
      </SecurityDemoProvider>
    </DeviceVerificationProvider>
  </Router>
);

export default App;
