import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import styles from './ChatDesign.module.css';

export function ResearchDrawer({ title, children, onClose }: {
  title: string;
  children: ReactNode;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);
  return <dialog ref={dialog} aria-label={title} className={styles.drawer} onCancel={onClose}
    onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}>
    <div className={styles.drawerContent}>
      <header><h2>{title}</h2><button type="button" onClick={onClose} aria-label="关闭"><X size={18} /></button></header>
      <div className={styles.drawerBody}>{children}</div>
    </div>
  </dialog>;
}
