import styles from '@/components/funnel/funnel.module.css';

export default function FunnelNotFound() {
  return (
    <main className={styles.notFound}>
      <h1>This quiz is not available</h1>
      <p>It may have been unpublished, or the link is incomplete.</p>
    </main>
  );
}
