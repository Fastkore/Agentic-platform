import { useEffect, useState } from 'react';
import { desktopChannel } from './fastkore';

// A narrow WebView2 pane is part of the Windows desktop workspace.
const phoneScreen = window.matchMedia('(max-width: 720px), (pointer: coarse) and (max-width: 960px) and (max-height: 600px)');
const phoneLayout = () => phoneScreen.matches && !desktopChannel();

export function usePhoneLayout() {
  const [phone, setPhone] = useState(phoneLayout);
  useEffect(() => {
    const update = () => setPhone(phoneLayout());
    phoneScreen.addEventListener('change', update);
    update();
    return () => phoneScreen.removeEventListener('change', update);
  }, []);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!phone || !viewport) return;
    const style = document.documentElement.style;
    const resize = () => {
      if (viewport.scale !== 1) return;
      style.setProperty('--phone-height', viewport.height + 'px');
      style.setProperty('--phone-keyboard-inset', Math.max(0, innerHeight - viewport.height - viewport.offsetTop) + 'px');
    };
    resize();
    viewport.addEventListener('resize', resize);
    viewport.addEventListener('scroll', resize);
    return () => {
      viewport.removeEventListener('resize', resize);
      viewport.removeEventListener('scroll', resize);
      style.removeProperty('--phone-height');
      style.removeProperty('--phone-keyboard-inset');
    };
  }, [phone]);
  return phone;
}
