import { useEffect, useRef } from 'react';
import { Outlet, useLocation } from 'react-router';

export default function ProductShell() {
  const location = useLocation();
  const previousPathRef = useRef(location.pathname);

  useEffect(() => {
    const previousPath = previousPathRef.current;
    const nextPath = location.pathname;
    previousPathRef.current = nextPath;

    window.scrollTo({ top: 0, left: 0 });
  }, [location.pathname]);

  return (
    <div className='min-h-screen bg-[#eeeeee] font-sans text-[#111111]'>
      <Outlet />
    </div>
  );
}
