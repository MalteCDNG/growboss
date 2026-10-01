import { PlantDetail } from '@/components/plant-detail';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <PlantDetail id={id} />;
}
