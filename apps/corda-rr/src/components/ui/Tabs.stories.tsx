import type { Meta, StoryObj } from '@storybook/react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/Tabs';

const meta: Meta<typeof Tabs> = {
  title: 'Molecules/Tabs',
  component: Tabs,
  tags: ['autodocs'],
  decorators: [
    (Story) => (
      <div style={{ width: 600 }}>
        <Story />
      </div>
    ),
  ],
};

export default meta;
type Story = StoryObj<typeof Tabs>;

export const Default: Story = {
  render: () => (
    <Tabs defaultValue='performance'>
      <TabsList>
        <TabsTrigger value='performance'>Performance</TabsTrigger>
        <TabsTrigger value='security'>Security</TabsTrigger>
        <TabsTrigger value='documents'>Documents</TabsTrigger>
        <TabsTrigger value='activity'>Activity</TabsTrigger>
      </TabsList>
      <TabsContent value='performance'>Performance content</TabsContent>
      <TabsContent value='security'>Security content</TabsContent>
      <TabsContent value='documents'>Documents content</TabsContent>
      <TabsContent value='activity'>Activity content</TabsContent>
    </Tabs>
  ),
};

export const TwoTabs: Story = {
  render: () => (
    <Tabs defaultValue='deposit'>
      <TabsList>
        <TabsTrigger value='deposit'>Deposit</TabsTrigger>
        <TabsTrigger value='redemption'>Redemption</TabsTrigger>
      </TabsList>
      <TabsContent value='deposit'>Deposit form</TabsContent>
      <TabsContent value='redemption'>Redemption form</TabsContent>
    </Tabs>
  ),
};
