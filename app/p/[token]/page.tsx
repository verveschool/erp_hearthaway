import '../../fonts/manrope.css';
import Checkout from './Checkout';
import './pay.css';
export const metadata = {
  title: 'Secure payment | HearthAway',
  description: 'Review and pay your HearthAway service fee.',
  manifest: null,
  openGraph: null,
  twitter: null,
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};
export const dynamic = 'force-dynamic';
export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  return <Checkout token={(await params).token} />;
}
