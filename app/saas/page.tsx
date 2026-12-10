// app/saas/page.tsx
'use client';

import { useEffect, useRef, useState, FormEvent, Suspense } from 'react';
import Image from 'next/image';
import { registerSaasCliente, PlanTier } from '@/app/lib/saas.api';
import { trackPixelCustom } from '@/app/lib/metaPixel';
import { passwordValida, REGLAS_PASSWORD } from '@/app/lib/passwordPolicy';
import { useTiers } from '@/app/lib/useTiers';
import { beneficiosDe, esContratable, esPagable, etiquetaPrecio } from '@/app/lib/planBeneficios';
import { useRubros } from '@/app/lib/useRubros';
import { rubroInicial } from '@/app/lib/rubros';
import VerificacionPendiente from '@/components/ui/VerificacionPendiente';
import MetaPixel from '@/components/ui/MetaPixel';
import { useSearchParams } from 'next/navigation';

type StatusState = 'idle' | 'loading' | 'verificar' | 'error';

const PLAN_LABELS: Record<PlanTier, string> = {
  FREE: 'Free',
  BASIC: 'Básico',
  PREMIUM: 'Premium',
  CUSTOM: 'Plan anual'
};

// Beneficios del rubro (vienen de la API); si no hay, el texto por defecto
const beneficiosO = (t: { features?: Record<string, unknown> } | undefined, porDefecto: string[]) => {
  const b = beneficiosDe(t?.features);
  return b.length ? b : porDefecto;
};

function SaasLandingPage() {
  const searchParams = useSearchParams();
  const planParam = (searchParams.get('plan') || 'FREE').toUpperCase() as PlanTier;
  const [selectedPlan, setSelectedPlan] = useState<PlanTier>(
    ['FREE', 'BASIC', 'PREMIUM', 'CUSTOM'].includes(planParam) ? planParam : 'FREE'
  );

  const [comercioNombre, setComercioNombre] = useState('');
  const [adminNombre, setAdminNombre] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [telefono, setTelefono] = useState('');
  const [password, setPassword] = useState('');

  const [status, setStatus] = useState<StatusState>('idle');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);
  const [fieldError, setFieldError] = useState<string | null>(null);
  const [emailVerificacion, setEmailVerificacion] = useState('');
  const [verPassword, setVerPassword] = useState(false);
  const [rubro, setRubro] = useState('');

  // Rubro: define qué módulos recibe la cuenta. La landing de cada vertical
  // puede mandarlo preseleccionado con ?rubro=educacion.
  const { rubros, loading: rubrosLoading, error: rubrosError } = useRubros();
  const rubroParam = searchParams.get('rubro');
  useEffect(() => {
    if (!rubro && rubros.length) setRubro(rubroInicial(rubroParam, rubros));
  }, [rubros, rubroParam, rubro]);

  const formRef = useRef<HTMLDivElement | null>(null);

  // Tráfico de Meta: el formulario va arriba (justo después del hero) y el
  // hero se acorta. Para el resto de las visitas la página queda como estaba.
  const utmSource = (searchParams.get('utm_source') || '').toLowerCase();
  const desdeAnuncio =
    !!searchParams.get('fbclid') || ['facebook', 'instagram', 'fb', 'ig'].includes(utmSource);

  // Embudo del alta: FormularioVisto (llegó al formulario) y
  // FormularioIniciado (tocó el primer campo). Una vez por visita.
  const formVistoRef = useRef(false);
  const formIniciadoRef = useRef(false);
  const eventoUnaVez = (ref: { current: boolean }, evento: string, reintentos = 3) => {
    if (ref.current) return;
    if (trackPixelCustom(evento, { plan: selectedPlan })) {
      ref.current = true;
    } else if (reintentos > 0) {
      // El Pixel carga después de la hidratación.
      setTimeout(() => eventoUnaVez(ref, evento, reintentos - 1), 1500);
    }
  };

  useEffect(() => {
    const el = formRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') return;
    const obs = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          eventoUnaVez(formVistoRef, 'FormularioVisto');
          obs.disconnect();
        }
      },
      { threshold: 0.2 }
    );
    obs.observe(el);
    return () => obs.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Precios y beneficios del rubro elegido (cambian por rubro)
  const { tiers, loading: tiersLoading, error: tiersError } = useTiers(rubro || null);

  const freeTier = tiers.find((t) => t.code.toUpperCase() === 'FREE');
  const basicTier = tiers.find((t) => t.code.toUpperCase() === 'BASIC');
  const premiumTier = tiers.find((t) => t.code.toUpperCase() === 'PREMIUM');
  const customTier = tiers.find((t) => t.code.toUpperCase() === 'CUSTOM');

  // Si el plan elegido (por ?plan= o por click) no se vende en este rubro, se vuelve
  // a FREE: si no, el alta pide un plan no disponible y la API responde 400.
  useEffect(() => {
    if (tiersLoading || !tiers.length || selectedPlan === 'FREE') return;
    const oferta = tiers.find((t) => t.code.toUpperCase() === selectedPlan);
    if (!oferta || !esPagable(oferta)) setSelectedPlan('FREE');
  }, [tiers, tiersLoading, selectedPlan]);

  const scrollToForm = () => {
    formRef.current?.scrollIntoView({ behavior: 'smooth' });
  };

  const handleSelectPlan = (plan: PlanTier) => {
    setSelectedPlan(plan);
    scrollToForm();
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();

    if (!rubro) {
      setStatus('error');
      setErrorMessage('Elegí el rubro de tu negocio.');
      setFieldError('rubro');
      return;
    }

    // Un solo campo "Tu nombre": la API pide nombre y apellido (NOT NULL, mín. 2).
    // Primera palabra = nombre, el resto = apellido; con una sola palabra se repite.
    const [nombre, ...resto] = adminNombre.trim().split(/\s+/);
    const apellido = resto.join(' ') || nombre;

    if (!passwordValida(password)) {
      setStatus('error');
      setErrorMessage('La contraseña tiene que cumplir los requisitos de abajo del campo.');
      setFieldError('password');
      return;
    }

    setStatus('loading');
    setErrorMessage(null);
    setFieldError(null);

    try {
      // CUIT y DNI ya no se piden en el alta: el CUIT se exige antes del primer
      // pedido (cuitMiddleware) y se carga desde el panel. Crear la cuenta
      // implica aceptar los términos (se muestra la leyenda junto al botón).
      const res = await registerSaasCliente({
        plan: selectedPlan,
        comercioNombre, adminNombre: nombre, adminApellido: apellido,
        adminEmail, telefono, password,
        aceptaTerminos: true, rubro,
      });

      // Sin sesión inmediata: la cuenta nace en PENDIENTE_VERIFICACION y el
      // login la rechaza hasta que el usuario haga clic en el mail.

      // Plan pago → checkout de MercadoPago. El aviso de verificación se lo
      // damos a la vuelta, en /auth/pago.
      if (res.paymentUrl) {
        window.location.href = res.paymentUrl;
        return;
      }

      setEmailVerificacion(res.emailVerificacion || adminEmail);
      setSuccessMessage(res.paymentWarning ?? null);
      setStatus('verificar');

      // Sin redirect por timeout: mandarlo al login cuando todavía no puede
      // loguear es una trampa.
    } catch (err: any) {
      setStatus('error');
      setErrorMessage(err?.message || 'Error creando la cuenta.');
      setFieldError(err?.field ?? null);
    }
};

  if (status === 'verificar') {
    return (
      <main className="flex min-h-screen flex-col bg-brand-50 text-brand-900">
        <header className="bg-brand-800 px-6 py-4">
          <div className="mx-auto max-w-5xl">
            <Image
              src="/assets/Logos/COUNTER CRM/COUNTER CRM Logo horizontal claro.png"
              alt="Counter CRM"
              width={160}
              height={40}
              className="object-contain"
              priority
            />
          </div>
        </header>

        <div className="mx-auto flex w-full max-w-lg flex-1 flex-col justify-center px-6 py-12">
          <VerificacionPendiente email={emailVerificacion} conAvisoBloqueo />
          {successMessage && (
            <p className="mt-4 rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {successMessage}
            </p>
          )}
        </div>
      </main>
    );
  }

  return (
    <main className="flex min-h-screen flex-col bg-brand-50 text-brand-900">
      {/* HERO */}
      <section className={`bg-brand-800 text-white ${desdeAnuncio ? 'order-1' : ''}`}>
        {/* Navbar con logo */}
        <div className="mx-auto flex max-w-6xl items-center justify-between px-6 py-4">
          <Image
            src="/assets/Logos/COUNTER CRM/COUNTER CRM Logo horizontal claro.png"
            alt="Counter CRM"
            width={160}
            height={40}
            className="object-contain"
            priority
          />
          <button
            onClick={() => handleSelectPlan('FREE')}
            className="rounded-full bg-accent-500 px-5 py-2 text-sm font-semibold text-white shadow-accent hover:bg-accent-400 transition"
          >
            Crear cuenta gratis
          </button>
        </div>

        <div
          className={`mx-auto flex max-w-6xl flex-col gap-10 px-6 lg:flex-row lg:items-center lg:py-20 ${
            desdeAnuncio ? 'py-8' : 'py-16'
          }`}
        >
          {/* Texto */}
          <div className="flex-1 space-y-6">
            <p className="inline-flex items-center rounded-full bg-brand-700 px-3 py-1 text-sm text-white/70">
              Counter CRM para negocios de barrio
            </p>
            <h1 className="font-display text-3xl font-bold tracking-tight sm:text-4xl lg:text-5xl">
              Registrá pedidos, caja y reportes
              <span className="block text-accent-500">
                sin hojas sueltas ni Excel.
              </span>
            </h1>
            <p className="max-w-xl text-white/70">
              Pensado para pizzerías, rotiserías y comercios familiares. Cargás
              tus productos una vez y todos los días ves cuánto vendiste, qué
              gastaste y qué te quedó.
            </p>

            <div className="flex flex-wrap gap-3">
              <button
                onClick={() => handleSelectPlan('FREE')}
                className="rounded-full bg-accent-500 px-6 py-3 text-sm font-semibold text-white shadow-accent hover:bg-accent-400 transition"
              >
                Crear cuenta Free
              </button>
              <button
                onClick={() => handleSelectPlan('BASIC')}
                className="rounded-full border border-white/30 px-6 py-3 text-sm font-semibold text-white hover:bg-brand-700 transition"
              >
                Ver planes y registrarme
              </button>
            </div>

            <p className="text-xs text-white/40">
              Sin tarjeta para el plan Free. Pensado para que lo pruebes en tu
              comercio real.
            </p>
          </div>

          {/* Mockup sencillo usando tus pantallas (en celular, con tráfico de anuncio, se oculta para llegar antes al formulario) */}
          <div className={`flex-1 ${desdeAnuncio ? 'hidden lg:block' : ''}`}>
            <div className="mx-auto max-w-md space-y-4">
              <div className="rounded-xl bg-white/5 p-4 shadow-lg ring-1 ring-white/10 backdrop-blur">
                <p className="mb-2 text-sm font-semibold text-white/80">
                  Reportes del día
                </p>
                <div className="grid grid-cols-2 gap-3 text-xs text-white/80">
                  <div className="rounded-lg bg-emerald-500/20 p-3">
                    <p className="text-emerald-100">Ventas</p>
                    <p className="text-lg font-bold">$36.000</p>
                  </div>
                  <div className="rounded-lg bg-rose-500/20 p-3">
                    <p className="text-rose-100">Gastos</p>
                    <p className="text-lg font-bold">$12.000</p>
                  </div>
                  <div className="col-span-2 rounded-lg bg-brand-600/40 p-3">
                    <p className="text-white/70">Clientes del día</p>
                    <p className="text-lg font-bold">Nuevos 7 · Recurrentes 21</p>
                  </div>
                </div>
              </div>

              <div className="rounded-2xl bg-white p-4 shadow-xl">
                <p className="mb-3 text-xs font-semibold text-brand-300">
                  Ejemplo de micrositio de pedidos
                </p>
                <div className="space-y-3 text-xs">
                  <div className="flex items-center justify-between rounded-lg border border-brand-200 px-3 py-2">
                    <div>
                      <p className="font-semibold text-brand-800">
                        Pizza muzarella
                      </p>
                      <p className="text-brand-300">$7.500</p>
                    </div>
                    <button className="rounded-full bg-brand-600 px-3 py-1 text-xs font-semibold text-white">
                      +
                    </button>
                  </div>
                  <div className="flex items-center justify-between rounded-lg border border-brand-200 px-3 py-2">
                    <div>
                      <p className="font-semibold text-brand-800">
                        Empanadas (docena)
                      </p>
                      <p className="text-brand-300">$9.000</p>
                    </div>
                    <button className="rounded-full bg-brand-600 px-3 py-1 text-xs font-semibold text-white">
                      +
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* BENEFICIOS */}
      <section className={`border-b border-brand-200 bg-white ${desdeAnuncio ? 'order-3' : ''}`}>
        <div className="mx-auto flex max-w-5xl flex-col gap-8 px-6 py-12 md:flex-row">
          <div className="md:w-1/3">
            <h2 className="text-xl font-semibold text-brand-800">
              Hecho para el día a día del comercio.
            </h2>
            <p className="mt-2 text-sm text-brand-300">
              Nada de pantallas eternas ni configuraciones raras. Lo que
              necesitás: pedidos, caja, gastos y reportes.
            </p>
          </div>
          <div className="grid flex-1 gap-5 md:grid-cols-2">
            <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
              <h3 className="text-sm font-semibold text-brand-800">
                Adiós al cuaderno
              </h3>
              <p className="mt-2 text-sm text-brand-300">
                Registrá cada pedido y venta en segundos y evitá perder plata
                por errores o olvidos.
              </p>
            </div>
            <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
              <h3 className="text-sm font-semibold text-brand-800">
                Cierre de caja sin cuentas
              </h3>
              <p className="mt-2 text-sm text-brand-300">
                El sistema te muestra qué vendiste, qué gastaste y cuánto te
                queda, sin Excel ni calculadora.
              </p>
            </div>
            <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
              <h3 className="text-sm font-semibold text-brand-800">
                Pedidos por WhatsApp
              </h3>
              <p className="mt-2 text-sm text-brand-300">
                Si elegís el plan Premium, tus clientes hacen el pedido desde un
                link y entra directo al CRM.
              </p>
            </div>
            <div className="rounded-xl border border-brand-200 bg-brand-50 p-4">
              <h3 className="text-sm font-semibold text-brand-800">
                Equipo ordenado
              </h3>
              <p className="mt-2 text-sm text-brand-300">
                Usuarios por rol: dueño, encargado, cajero. Cada uno ve lo que
                necesita, nada más.
              </p>
            </div>
          </div>
        </div>
      </section>

      {/* PLANES */}
      <section className={`bg-brand-800 py-14 text-white ${desdeAnuncio ? 'order-4' : ''}`}>
        <div className="mx-auto max-w-5xl px-6">
          <div className="mb-8 text-center">
            <h2 className="font-display text-2xl font-semibold">Planes para tu comercio</h2>
            <p className="mt-2 text-sm text-white/70">
              Empezá gratis y cuando tu negocio lo pida, pasás a un plan pago.
            </p>
            {tiersLoading && (
              <p className="mt-2 text-xs text-white/40">Cargando precios...</p>
            )}
            {tiersError && (
              <p className="mt-2 text-xs text-red-400">
                Error cargando precios: {tiersError}
              </p>
            )}
          </div>

          <div className="grid gap-6 md:grid-cols-3">
            {/* FREE */}
            <PlanCard
              title="Free"
              description="Para probar el sistema en tu comercio."
              price={freeTier ? etiquetaPrecio(freeTier, { gratis: true }) : 'Sin costo'}
              features={beneficiosO(freeTier, [
                'Registro de pedidos del día',
                'Gestión básica de productos',
                'Caja diaria simple',
              ])}
              plan="FREE"
              selected={selectedPlan === 'FREE'}
              disabled={!!freeTier && !esContratable(freeTier)}
              onSelect={handleSelectPlan}
            />

            {/* BASIC */}
            <PlanCard
              title="Básico"
              description="Para comercios que usan el CRM todos los días."
              price={etiquetaPrecio(basicTier)}
              highlight
              features={beneficiosO(basicTier, [
                'Todo lo del plan Free',
                'Pedidos y productos sin límite',
                'Cierre de caja y gastos',
              ])}
              plan="BASIC"
              selected={selectedPlan === 'BASIC'}
              disabled={!basicTier || !esPagable(basicTier)}
              onSelect={handleSelectPlan}
            />

            {/* PREMIUM */}
            <PlanCard
              title="Premium"
              description="Para dueños que quieren ver el negocio completo."
              price={etiquetaPrecio(premiumTier)}
              features={beneficiosO(premiumTier, [
                'Todo lo del plan Básico',
                'Reportes diarios y por medio de pago',
                'Micrositio y bot de pedidos por WhatsApp',
              ])}
              plan="PREMIUM"
              selected={selectedPlan === 'PREMIUM'}
              disabled={!premiumTier || !esPagable(premiumTier)}
              onSelect={handleSelectPlan}
            />
            {/* CUSTOM */}
            <PlanCard
              title="Plan anual"
              description="Paga menos abonando en un solo pago anual."
              price={etiquetaPrecio(customTier)}
              features={beneficiosO(customTier, [
                'Todo lo del plan Básico',
                'Reportes diarios y por medio de pago',
                'Micrositio y bot de pedidos por WhatsApp',
              ])}
              plan="CUSTOM"
              selected={selectedPlan === 'CUSTOM'}
              disabled={!customTier || !esPagable(customTier)}
              onSelect={handleSelectPlan}
            />
          </div>

          <p className="mt-4 text-center text-xs text-white/40">
            Los límites exactos de cada plan (productos, usuarios, etc.) se
            pueden ajustar más adelante en el backend.
          </p>
        </div>
      </section>

      {/* FORMULARIO DE REGISTRO */}
      <section ref={formRef} className={`bg-white py-14 ${desdeAnuncio ? 'order-2' : ''}`}>
        <div className="mx-auto max-w-3xl px-6">
          <div className="mb-6 text-center">
            <h2 className="font-display text-2xl font-semibold text-brand-800">
              Crear cuenta {PLAN_LABELS[selectedPlan]}
            </h2>
            <p className="mt-2 text-sm text-brand-300">
              {selectedPlan === 'FREE'
                ? 'Gratis y sin tarjeta. Te mandamos un mail para activar la cuenta.'
                : 'Completá los datos de tu comercio. Vamos a crear un usuario administrador para que empieces a usar el CRM.'}
            </p>
          </div>

          <form
            onSubmit={handleSubmit}
            onFocusCapture={() => eventoUnaVez(formIniciadoRef, 'FormularioIniciado')}
            className="space-y-6 rounded-2xl border border-brand-200 bg-brand-50 p-6 shadow-sm"
          >
            {/* Plan seleccionado (solo lectura): en FREE ya lo dice el título */}
            {selectedPlan !== 'FREE' && (
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide text-brand-300">
                Plan seleccionado
              </label>
              <div className="mt-1 inline-flex rounded-full bg-brand-600 px-3 py-1 text-xs font-semibold text-white">
                {PLAN_LABELS[selectedPlan]}
              </div>
            </div>
            )}

            {/* Rubro del negocio */}
            <div>
              <label htmlFor="rubro" className="block text-sm font-medium text-brand-800">
                Rubro del negocio
              </label>
              <select
                id="rubro"
                value={rubro}
                onChange={(e) => {
                  setRubro(e.target.value);
                  if (fieldError === 'rubro') setFieldError(null);
                }}
                required
                disabled={rubrosLoading || !!rubrosError}
                aria-invalid={fieldError === 'rubro'}
                className={`mt-1 w-full rounded-lg border px-3 py-2 text-sm shadow-sm focus:border-brand-600 focus:outline-none disabled:bg-brand-50 md:w-1/2 ${
                  fieldError === 'rubro' ? 'border-red-500' : 'border-brand-200'
                }`}
              >
                {rubrosLoading && <option value="">Cargando rubros...</option>}
                {!rubrosLoading && !rubrosError && !rubro && <option value="">Elegí un rubro</option>}
                {rubros.map((r) => (
                  <option key={r.codigo} value={r.codigo}>
                    {r.nombre}
                  </option>
                ))}
              </select>
              {rubrosError ? (
                <p className="mt-1 text-xs text-red-600">
                  No pudimos cargar los rubros. Recargá la página para intentar de nuevo.
                </p>
              ) : (
                <p className="mt-1 text-xs text-brand-300">
                  Según el rubro preparamos los módulos de tu cuenta.
                </p>
              )}
            </div>

            {/* Datos del alta: comercio, contacto y acceso */}
            <div className="grid gap-4 md:grid-cols-2">
              <div className="md:col-span-2">
                <label htmlFor="comercio" className="block text-sm font-medium text-brand-800">
                  Nombre del comercio
                </label>
                <input
                  id="comercio"
                  type="text"
                  autoComplete="organization"
                  value={comercioNombre}
                  onChange={(e) => setComercioNombre(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-brand-200 px-3 py-2 text-base shadow-sm focus:border-brand-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="nombre" className="block text-sm font-medium text-brand-800">
                  Tu nombre
                </label>
                <input
                  id="nombre"
                  type="text"
                  autoComplete="name"
                  value={adminNombre}
                  onChange={(e) => setAdminNombre(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-brand-200 px-3 py-2 text-base shadow-sm focus:border-brand-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="telefono" className="block text-sm font-medium text-brand-800">
                  Celular / WhatsApp
                </label>
                <input
                  id="telefono"
                  type="tel"
                  autoComplete="tel"
                  value={telefono}
                  onChange={(e) => setTelefono(e.target.value)}
                  required
                  placeholder="3512345678"
                  className="mt-1 w-full rounded-lg border border-brand-200 px-3 py-2 text-base shadow-sm focus:border-brand-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="email" className="block text-sm font-medium text-brand-800">
                  Email
                </label>
                <input
                  id="email"
                  type="email"
                  autoComplete="email"
                  value={adminEmail}
                  onChange={(e) => setAdminEmail(e.target.value)}
                  required
                  className="mt-1 w-full rounded-lg border border-brand-200 px-3 py-2 text-base shadow-sm focus:border-brand-600 focus:outline-none"
                />
              </div>
              <div>
                <label htmlFor="password" className="block text-sm font-medium text-brand-800">
                  Contraseña
                </label>
                <div className="relative">
                  <input
                    id="password"
                    type={verPassword ? 'text' : 'password'}
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                    aria-invalid={fieldError === 'password'}
                    className="mt-1 w-full rounded-lg border border-brand-200 px-3 py-2 pr-16 text-base shadow-sm focus:border-brand-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setVerPassword((v) => !v)}
                    className="absolute right-2 top-1/2 mt-0.5 -translate-y-1/2 px-2 text-xs font-medium text-brand-600"
                  >
                    {verPassword ? 'Ocultar' : 'Ver'}
                  </button>
                </div>
                <ul className="mt-1 flex flex-wrap gap-x-3 text-xs">
                  {REGLAS_PASSWORD.map((r) => (
                    <li key={r.id} className={r.ok(password) ? 'text-green-600' : 'text-brand-300'}>
                      {r.ok(password) ? '✓' : '•'} {r.texto}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
              {status === 'loading' && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-white/80 backdrop-blur-sm">
                  <div className="text-center">
                    <div className="mb-4 h-10 w-10 animate-spin rounded-full border-4 border-brand-200 border-t-brand-600 mx-auto"></div>
                    <p className="text-brand-800 font-medium">Creando tu cuenta...</p>
                  </div>
                </div>
              )}

            {/* Mensajes */}
            {status === 'error' && errorMessage && (
              <p className="text-sm text-red-600">{errorMessage}</p>
            )}

            {/* Términos: crear la cuenta implica aceptarlos */}
            <p className="text-xs text-brand-300">
              Al crear la cuenta aceptás los términos y condiciones del servicio.
            </p>

            {/* Submit */}
            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={status === 'loading' || !rubro}
                className="inline-flex items-center rounded-full bg-brand-600 px-6 py-2 text-sm font-semibold text-white shadow-brand hover:bg-brand-700 disabled:opacity-60"
              >
                {status === 'loading' ? 'Creando cuenta...' : 'Crear mi cuenta'}
              </button>
            </div>
          </form>
        </div>
      </section>

      {/* CTA final */}
      <section className={`border-t border-brand-200 bg-brand-800 py-10 ${desdeAnuncio ? 'order-5' : ''}`}>
        <div className="mx-auto flex max-w-3xl flex-col items-center gap-4 px-6 text-center">
          <Image
            src="/assets/Logos/COUNTER CRM/COUNTER CRM Logo horizontal claro.png"
            alt="Counter CRM"
            width={140}
            height={36}
            className="object-contain mb-2"
          />
          <h3 className="font-display text-lg font-semibold text-white">
            ¿Listo para dejar el cuaderno y las cuentas a mano?
          </h3>
          <p className="text-sm text-white/70">
            Empezá con el plan Free y si te sirve, después pasás a Básico o
            Premium sin perder tus datos.
          </p>
          <button
            onClick={() => handleSelectPlan('FREE')}
            className="mt-2 rounded-full bg-accent-500 px-6 py-2 text-sm font-semibold text-white shadow-accent hover:bg-accent-400 transition"
          >
            Crear cuenta Free
          </button>
        </div>
      </section>
    </main>
  );
}

interface PlanCardProps {
  title: string;
  description: string;
  price: string;
  features: string[];
  plan: PlanTier;
  selected: boolean;
  highlight?: boolean;
  disabled?: boolean;
  onSelect: (plan: PlanTier) => void;
}

function PlanCard({
  title,
  description,
  price,
  features,
  plan,
  selected,
  highlight,
  disabled,
  onSelect,
}: PlanCardProps) {
  return (
    <div
      className={`relative flex flex-col justify-between rounded-2xl border px-4 py-5 text-sm shadow-sm ${
        highlight
          ? 'border-accent-500 bg-brand-700/60'
          : 'border-brand-700 bg-brand-800/40'
      } ${selected ? 'ring-2 ring-accent-500' : ''} ${
        disabled ? 'opacity-60' : ''
      }`}
    >
      {disabled && (
        <span className="absolute right-4 top-4 rounded-full bg-white/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-white/70">
          Próximamente
        </span>
      )}
      <div className="space-y-3">
        <p className="text-xs font-semibold uppercase tracking-wide text-white/60">
          {title}
        </p>
        <p className="text-lg font-semibold text-white">{price}</p>
        <p className="text-xs text-white/60">{description}</p>
        <ul className="mt-3 space-y-2 text-xs text-white/80">
          {features.map((f) => (
            <li key={f} className="flex items-start gap-2">
              <span className="mt-0.5 h-1.5 w-1.5 rounded-full bg-accent-500" />
              <span>{f}</span>
            </li>
          ))}
        </ul>
      </div>
      <button
        onClick={() => onSelect(plan)}
        disabled={disabled}
        className="mt-4 rounded-full bg-white px-4 py-2 text-xs font-semibold text-brand-800 hover:bg-brand-50 transition disabled:cursor-not-allowed disabled:bg-white/40 disabled:text-brand-800/60 disabled:hover:bg-white/40"
      >
        Elegir {title}
      </button>
    </div>
  );
}

export default function SaasLandingPageWithSuspense() {
  return (
    <Suspense fallback={null}>
      <MetaPixel />
      <SaasLandingPage />
    </Suspense>
  );
}

